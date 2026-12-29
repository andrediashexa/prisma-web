# Single sign-on with Microsoft and Google

**TL;DR:** users can sign in to prisma-web with their Microsoft (Entra ID) or Google account,
besides a username and password (#161). It uses OpenID Connect: the authorization code flow with
PKCE, and the ID token's signature is checked against the provider's published keys. An
administrator registers prisma-web as an application at the provider, then turns the provider on
in **Administration > Single sign-on**. An account signs in as the user it was linked to, or else as the
user whose email matches; prisma-web can also create users from allowed domains. The keywords
MUST, SHOULD and MAY are used as in RFC 2119.

| 5W2H | |
|---|---|
| **What** | Signing in with Microsoft Entra ID or Google; how to register the application at each; how accounts are matched to users; how it is tested. |
| **Why** | An organization that manages its people in Microsoft 365 or Google Workspace should not keep a second set of passwords, and an account turned off there should stop opening prisma-web. |
| **Who** | A global administrator configures it; any user may sign in with it. |
| **Where** | Administration > Single sign-on; `back/crates/server/src/sso.rs` and `routes/sso.rs`; the sign-in page; `scripts/sso-mock.py` for the tests. |
| **When** | From 0.79.0, whenever an administrator turns a provider on. |
| **How** | OpenID Connect discovery, then the authorization code flow with `state`, `nonce` and PKCE S256; the ID token is checked (RS256 signature, issuer, audience, expiry, nonce). |
| **How much** | One application registration per provider. Nothing to install: the back end reaches the provider over HTTPS. |

## Before you start

- prisma-web MUST be reached at a stable address, the one users type, for example
  `https://prisma.example.com`. Set it as **Address of prisma-web** in Administration > Single sign-on:
  each provider's **redirect URI** is made from it,
  `<address>/api/auth/sso/<microsoft|google>/callback`.
- Over HTTPS, set `COOKIE_SECURE=true` (see `proxy/Caddyfile`). Google accepts `http://` only for
  `localhost`, so a Google sign-in needs HTTPS in practice; Microsoft Entra ID also requires HTTPS
  except for `localhost`.
- The back end MUST reach `login.microsoftonline.com` or `accounts.google.com` and
  `oauth2.googleapis.com`/`www.googleapis.com` over HTTPS.

## Microsoft Entra ID

1. In the Microsoft Entra admin center: **App registrations > New registration**. Name it
   (prisma-web); **Supported account types**: *Accounts in this organizational directory only*
   (single tenant).
2. **Redirect URI**: platform **Web**, the redirect URI shown in prisma-web.
3. Copy the **Application (client) ID** and the **Directory (tenant) ID** from the overview.
4. **Certificates & secrets > New client secret**; copy its **Value** (not its ID). Note when it
   expires: on that day the sign-in stops until a new one is saved.
5. In prisma-web, Microsoft: the client ID, the secret, the tenant ID (or one of the tenant's
   domains), **Turned on**, **Save Microsoft**.

The tenant MUST be one organization's: `common`, `organizations` and `consumers` are refused,
since they would let any organization's accounts in. The account is identified by its sign-in name
(`preferred_username`, the UPN), which the tenant's administrators control; Entra ID's `email`
claim is not verified and is never used.

## Google

1. In Google Cloud console, a project for prisma-web: **Google Auth Platform > Branding** (the
   consent screen); for Google Workspace, **Audience: Internal**, so only the organization's
   accounts can sign in.
2. **Clients > Create client**: type **Web application**; **Authorized redirect URIs**: the redirect
   URI shown in prisma-web.
3. Copy the **Client ID** and the **Client secret**.
4. In prisma-web, Google: the client ID, the secret, **Turned on**, **Save Google**.

Google's email MUST be verified. With **Allowed domains** set, only Google Workspace accounts of
those domains are accepted (the `hd` claim): a personal Google account that merely carries an email
at the domain is refused.

## How an account finds its user

1. An account linked before (its provider and subject) signs in as that user.
2. Otherwise, the user whose **Email** (set in Users) is the account's email, and the account is
   linked to it.
3. Otherwise, when **Create a user for a new account from an allowed domain** is on, a user is
   created with the role chosen, a username from the email, and no password. That option needs the
   allowed domains: without them any account at the provider would get in.
4. Otherwise the sign-in is refused: "There is no prisma-web user for this account."

A disabled user does not sign in by any way. Changing a user's email unlinks its accounts, and
**Unlink accounts** in the user's menu does the same; the next sign-in matches by email again.
Router access (#6) works as for any user. Every sign-in, refusal, configuration change, creation
and unlink is in the change log; the client secret never is, and the API never sends it back.

Refusals are shown on the sign-in page: cancelled at the provider, took too long or used twice,
not turned on, email not verified, domain not allowed, no user, user disabled, or failed (the
change log has the provider's answer).

## Security notes

- `state` is random, kept only as a hash for ten minutes, bound to the browser by a cookie
  (`pw_sso`, `SameSite=Lax`, HttpOnly, limited to `/api/auth/sso`), and used once.
- The `nonce` and the PKCE verifier are random per sign-in; the ID token MUST carry the nonce.
- The ID token MUST be RS256, signed by a key from the provider's `jwks_uri`, with the issuer from
  the discovery document, the client ID as audience, and not expired (two minutes of leeway).
- The page after a sign-in goes back only to a path inside prisma-web.
- The session is the same as a password sign-in's (`pw_session`, `SameSite=Strict`). The callback
  answers with a page that moves on by itself instead of a redirect, so the new session cookie is
  sent with the next page.

## Tests

The tests never use a real provider. `scripts/sso-mock.py` (the `sso-mock` service, `mock`
profile) is a simulated Microsoft and Google: it signs in whoever is typed, and only for its own
client IDs (`mock-google-client`/`mock-google-secret`, `mock-microsoft-client`/
`mock-microsoft-secret`). The browser reaches it on `127.0.0.1:8092` (`SSO_MOCK_PORT`). The back
end uses it only when these are set, as in a test stack's `.env`:

```sh
SSO_GOOGLE_ISSUER=http://sso-mock:8092/google
SSO_MICROSOFT_AUTHORITY=http://sso-mock:8092/microsoft
```

An installation MUST NOT set them: unset, the back end reads the real providers. Administration > Single
sign-on warns when they are set. `scripts/e2e.py` (the sign-in, every refusal, linking, creating,
unlinking) and `ui-tests/tests/sso.spec.ts` (configured from Administration > Single sign-on, signed in from the sign-in
page) need them.
