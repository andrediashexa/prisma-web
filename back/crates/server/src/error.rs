use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use prisma_proto::v1::Diagnostics;
use tonic::Code;
use serde_json::json;

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("not authenticated")]
    Unauthorized,
    #[error("not allowed to perform this action")]
    Forbidden,
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Conflict(String),
    /// The running configuration moved since the candidate was opened (#10).
    #[error("{0}")]
    Stale(String),
    /// The candidate sat idle until Prisma closed it (#11).
    #[error("{0}")]
    Expired(String),
    /// The box's account for this router cannot change anything (#28).
    #[error("{0}")]
    ReadOnly(String),
    /// A service prisma-web relies on is not there (the updater, #103).
    #[error("{0}")]
    Unavailable(String),
    #[error("too many attempts; try again in {0} minute(s)")]
    TooManyAttempts(u64),
    #[error("{0}")]
    Prisma(Box<tonic::Status>),
    #[error(transparent)]
    Db(#[from] sqlx::Error),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<tonic::Status> for AppError {
    fn from(s: tonic::Status) -> Self {
        Self::Prisma(Box::new(s))
    }
}

impl AppError {
    fn status_and_code(&self) -> (StatusCode, &'static str) {
        match self {
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
            Self::BadRequest(_) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid"),
            Self::Conflict(_) => (StatusCode::CONFLICT, "conflict"),
            Self::ReadOnly(_) => (StatusCode::FORBIDDEN, "router_read_only"),
            Self::Expired(_) => (StatusCode::GONE, "candidate_expired"),
            Self::Stale(_) => (StatusCode::CONFLICT, "candidate_stale"),
            Self::TooManyAttempts(_) => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
            Self::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, "unavailable"),
            // VTY refusals go back to the user with the VTY's own report.
            Self::Prisma(s) => match s.code() {
                Code::InvalidArgument => (StatusCode::UNPROCESSABLE_ENTITY, "router_rejected"),
                Code::FailedPrecondition => (StatusCode::CONFLICT, "router_refused"),
                Code::NotFound => (StatusCode::NOT_FOUND, "router_not_found"),
                Code::PermissionDenied => (StatusCode::FORBIDDEN, "router_forbidden"),
                Code::DeadlineExceeded => (StatusCode::GATEWAY_TIMEOUT, "router_timeout"),
                // A box older than the rpc: the front falls back to what it had before (#27).
                Code::Unimplemented => (StatusCode::NOT_IMPLEMENTED, "router_unimplemented"),
                _ => (StatusCode::BAD_GATEWAY, "router_unavailable"),
            },
            Self::Db(_) | Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = self.status_and_code();
        // A refusal can echo the line it refuses, a secret in it (#101): masked as every text is,
        // and a secret found in one of its lines is blanked wherever else it is quoted.
        let secrets: Vec<String> = match &self {
            Self::Prisma(s) => {
                let d = prisma_proto::diagnostics(s).unwrap_or_default();
                let all = [s.message().to_string(), d.output.clone()].into_iter().chain(d.items.iter().flat_map(|i| [i.line.clone(), i.message.clone()]));
                all.flat_map(|t| crate::routes::config::secrets_in(&t)).collect()
            }
            _ => vec![],
        };
        let mask = |t: &str| secrets.iter().fold(crate::routes::config::mask_text(t), |t, x| t.replace(x.as_str(), crate::routes::config::MASKED));
        let diagnostics: Option<Diagnostics> = match &self {
            Self::Prisma(s) => prisma_proto::diagnostics(s).map(|mut d| {
                d.output = mask(&d.output);
                for i in &mut d.items {
                    i.line = mask(&i.line);
                    i.message = mask(&i.message);
                }
                d
            }),
            _ => None,
        };
        let message = match &self {
            Self::Db(e) => {
                tracing::error!(error = %e, "database error");
                "internal error".to_string()
            }
            Self::Internal(e) => {
                tracing::error!(error = ?e, "internal error");
                "internal error".to_string()
            }
            Self::Prisma(s) => {
                if matches!(s.code(), Code::Unavailable | Code::Unknown | Code::Internal) {
                    tracing::warn!(code = ?s.code(), error = %s.message(), "failed to talk to Prisma");
                }
                mask(&crate::grpc::describe(s))
            }
            other => other.to_string(),
        };
        let body = json!({ "error": { "code": code, "message": message, "diagnostics": diagnostics } });
        (status, Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use prisma_proto::v1::{diagnostic::Severity, Diagnostic, Diagnostics};

    use super::*;

    #[tokio::test]
    async fn vty_refusal_reaches_the_client_with_its_diagnostics() {
        let diag = Diagnostics {
            items: vec![Diagnostic {
                severity: Severity::Error as i32,
                message: "mtu must be between 1280 and 9216".into(),
                path: vec!["interface lan0".into()],
                line: "mtu 1000".into(),
                ..Default::default()
            }],
            output: "error: mtu must be between 1280 and 9216".into(),
            ..Default::default()
        };
        let status = prisma_proto::with_diagnostics(tonic::Status::invalid_argument("refused"), &diag);
        let resp = AppError::from(status).into_response();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["error"]["code"], "router_rejected");
        let item = &v["error"]["diagnostics"]["items"][0];
        assert_eq!(item["severity"], "error");
        assert_eq!(item["line"], "mtu 1000");
        assert_eq!(item["path"][0], "interface lan0");
    }

    #[tokio::test]
    async fn a_refusal_never_echoes_a_secret() {
        let key = "aGVsbG8gd29ybGQsIHRoaXMgaXMgYSBrZXkgb2YgMzI=";
        let diag = Diagnostics {
            items: vec![Diagnostic { line: format!("tunnel wireguard private-key {key}"), message: format!("bad key {key}"), ..Default::default() }],
            output: format!("% tunnel wireguard private-key {key}: refused"),
            ..Default::default()
        };
        let status = prisma_proto::with_diagnostics(tonic::Status::invalid_argument(format!("tunnel wireguard private-key {key}")), &diag);
        let body = axum::body::to_bytes(AppError::from(status).into_response().into_body(), 64 * 1024).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("private-key <set, not shown>") && !text.contains(key), "{text}");
    }

    #[test]
    fn grpc_codes_map_to_http() {
        let code = |s: tonic::Status| AppError::from(s).status_and_code();
        assert_eq!(code(tonic::Status::failed_precondition("x")).0, StatusCode::CONFLICT);
        assert_eq!(code(tonic::Status::unavailable("x")).0, StatusCode::BAD_GATEWAY);
        assert_eq!(code(tonic::Status::deadline_exceeded("x")).0, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(code(tonic::Status::permission_denied("x")).0, StatusCode::FORBIDDEN);
        assert_eq!(code(tonic::Status::unimplemented("x")), (StatusCode::NOT_IMPLEMENTED, "router_unimplemented"));
    }
}
