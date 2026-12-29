#!/usr/bin/env python3
"""End-to-end test of prisma-web against the docker compose stack.

Checks through the API the acceptance criteria of issue #3 (gRPC integration),
using prisma-mock as the Prisma. It creates its own router and user, removes
them at the end, and reverts the configuration change it applies.

Usage:
    E2E_USER=admin E2E_PASSWORD=... scripts/e2e.py [--base http://[::1]]
    E2E_USER=admin E2E_PASSWORD=... scripts/e2e.py --lab https://192.0.2.166:50051 \
        --lab-profile host/prisma-api        # real Prisma: READ-ONLY, no commit

Uses only the standard library. Exits with code 1 on the first failed check.
"""

import argparse
import http.cookiejar
import ipaddress
import json
import re
import subprocess
import tempfile
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

PASSED = 0


class Client:
    def __init__(self, base):
        self.base = base.rstrip("/")
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )

    def call(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + "/api" + path, data=data, method=method)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with self.opener.open(req, timeout=40) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, (json.loads(raw) if raw else None)

    def call_raw(self, method, path):
        """A call whose answer is not JSON: (status, content type, bytes)."""
        req = urllib.request.Request(self.base + "/api" + path, method=method)
        try:
            with self.opener.open(req, timeout=60) as r:
                return r.status, r.headers.get("Content-Type", ""), r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Content-Type", ""), e.read()

    def get(self, p):
        return self.call("GET", p)

    def post(self, p, b=None):
        return self.call("POST", p, {} if b is None else b)

    def put(self, p, b):
        return self.call("PUT", p, b)

    def patch(self, p, b):
        return self.call("PATCH", p, b)

    def delete(self, p):
        return self.call("DELETE", p)


def check(cond, what, detail=None):
    global PASSED
    if not cond:
        print(f"FAILED: {what}")
        if detail is not None:
            print(f"        {json.dumps(detail, ensure_ascii=False)[:600]}")
        sys.exit(1)
    PASSED += 1
    print(f"ok      {what}")


def wait_for(fn, what, timeout=30):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        ok, last = fn()
        if ok:
            check(True, what)
            return last
        time.sleep(1)
    check(False, what, last)


def check_backfill(admin, R, iface, registered_at):
    """Samples older than the router's registration can only come from the box's history (#26)."""
    def older(path):
        b = admin.get(path)[1]
        return [x for x in b["samples"] if datetime.fromisoformat(x["timestamp"]).timestamp() < registered_at - 90]
    traffic = older(f"{R}/metrics/traffic?interface={iface}&minutes=1440")
    cgnat = older(f"{R}/metrics/cgnat?minutes=1440")
    check(traffic and cgnat, f"charts backfilled from GetHistory ({len(traffic)} traffic and {len(cgnat)} CGNAT points before registration)")


def long_history_checks(admin, R):
    """The charts' long history (#176): the minutes stored each minute, from the box's refilled day
    on, and the hours from them; windows beyond 24 hours and ranges typed by hand."""
    now = datetime.now(timezone.utc)
    iso = lambda t: t.isoformat().replace("+00:00", "Z")
    # 30 to 2 hours ago starts before the memory's day: it reads the stored minutes.
    rng = f"from={iso(now - timedelta(hours=30))}&to={iso(now - timedelta(hours=2))}"
    b = wait_for(
        lambda: (lambda b: (b.get("source") == "minute" and len(b.get("samples", [])) > 10, b))(admin.get(f"{R}/metrics/traffic?interface=wan0&{rng}")[1]),
        "a range older than a day reads the stored minutes (#176)", timeout=150)
    pts = (b or {}).get("samples", [])
    check(pts and all(p["rx_peak"] >= p["rx_bps"] and p["tx_peak"] >= p["tx_bps"] for p in pts) and b["step_seconds"] % 60 == 0,
          "each stored point carries its average and its highest sample, in whole minutes", pts[:2])
    check(pts and all(now - timedelta(hours=30) < datetime.fromisoformat(p["timestamp"]) <= now - timedelta(hours=2) for p in pts),
          "a range's points lie within it", [pts[0]["timestamp"], pts[-1]["timestamp"]] if pts else pts)
    st, b = admin.get(f"{R}/metrics/traffic?interface=wan0&minutes={30 * 1440}")
    check(st == 200 and b["source"] == "hour" and b["step_seconds"] == 4 * 3600 and len(b["samples"]) >= 1,
          "30 days read the hours, a point every 4 hours", {k: b.get(k) for k in ("source", "step_seconds")} if b else b)
    st, b = admin.get(f"{R}/metrics/cgnat?minutes={7 * 1440}")
    check(st == 200 and b["source"] == "minute" and len(b["samples"]) > 10 and all(p["sessions"] >= 0 for p in b["samples"]),
          "a week of CGNAT reads the stored minutes", {k: b.get(k) for k in ("source", "step_seconds")} if b else b)
    st, b = admin.get(f"{R}/metrics/traffic?interface=wan0&minutes=60")
    check(st == 200 and b["source"] == "memory", "the last hour still reads the memory", b.get("source") if b else b)
    for path in ("traffic?interface=wan0&minutes=1440", "cgnat?minutes=1440"):
        st, b = admin.get(f"{R}/metrics/{path}")
        check(st == 200 and b["source"] == "memory", f"the last 24 hours read the memory too, at its 5 s samples ({path.split('?')[0]}, #178)", b.get("source") if b else b)
    st, b = admin.get(f"{R}/metrics/traffic?interface=wan0&from={iso(now - timedelta(hours=1))}&to={iso(now - timedelta(hours=2))}")
    check(st == 422 and "before its end" in str(b), "a backwards range is refused", b)
    st, b = admin.get(f"{R}/metrics/cgnat?from={iso(now - timedelta(days=500))}")
    check(st == 422 and "400 days" in str(b), "a range older than the hours are kept is refused", b)


def tls_test(client, url, profile=None, server_name=None):
    body = {"api_url": url}
    if profile:
        body.update(tls_profile=profile, tls_server_name=server_name)
    return client.post("/routers/test", body)


def tls_checks(admin, args):
    """mTLS (issue #4): profiles, acceptance and every kind of refusal."""
    st, profiles = admin.get("/routers/tls-profiles")
    ids = {p["id"]: p for p in profiles or []}
    check(st == 200 and ids.get("dev/mock", {}).get("account") == "prisma-web-dev", "TLS profiles listed with the account (CN)", profiles)
    check("BEGIN" not in json.dumps(profiles), "profile listing exposes neither certificate nor key")
    m = args.tls_mock
    st, b = tls_test(admin, m, "dev/mock", args.server_name)
    check(st == 200 and b["account"] == "prisma-web-dev", "mTLS with the right profile connects and shows the account", b)
    check((b.get("access") or {}).get("role") == "administrator", "connection test shows the role the box gives the account (WhoAmI)", b)
    st, b = tls_test(admin, m, "dev/other-ca", args.server_name)
    check(st == 422 and "UnknownIssuer" in b["error"]["message"], "server from an unknown CA is refused", b)
    st, b = tls_test(admin, m, "dev/intruder", args.server_name)
    check(st == 422, "client from another CA is refused by the server", b)
    st, b = tls_test(admin, m, "dev/mock", "wrong-name")
    check(st == 422 and "wrong-name" in b["error"]["message"], "wrong server name is refused", b)
    st, b = tls_test(admin, m.replace("https://", "http://"))
    check(st == 422, "mTLS server refuses a connection without TLS", b)
    st, b = tls_test(admin, m)
    check(st == 422 and "TLS profile" in b["error"]["message"], "https:// without a profile is refused", b)
    st, b = tls_test(admin, args.mock, "dev/mock", args.server_name)
    check(st == 422, "profile with http:// is refused", b)
    # Uptime breakdown (Prisma 0.148.7, #20): prisma-mock-2 reports a dataplane
    # that restarted by itself.
    st, r = admin.post("/routers", {"name": f"e2e-tls-{uuid.uuid4().hex[:6]}", "api_url": m, "tls_profile": "dev/mock", "tls_server_name": args.server_name})
    check(st == 201, "router registered over mTLS", r)
    try:
        st, sysinfo = admin.get(f"/routers/{r['id']}/system")
        check(st == 200 and sysinfo.get("boot_time") and sysinfo.get("dataplane_restarted") is True,
              "mock with a restarted dataplane reports dataplane_restarted", sysinfo)
        candidate_expiry_checks(admin, f"/routers/{r['id']}")
        log_export_checks(admin, r["id"])
        st, b = admin.post(f"/routers/{r['id']}/system/reboot", {"confirm": r["name"]})
        check(st == 403 and "prisma-operator" in errmsg(b), "a box whose account has no operator refuses prisma-web, in its words (#50, #51)", b)
        s = wait_for(lambda: (lambda s: (s.get("access") is not None, s))(next(x for x in admin.get("/routers/status")[1] if x["id"] == r["id"])),
                     "WhoAmI of the 0.149.26 mock")
        check(s["access"].get("can_operate") is False, "and WhoAmI says so (can_operate false)", s["access"])
        st, evs = sse(admin, f"/routers/{r['id']}/system/upgrade", {"version": ""})
        check(st == 200 and any(e == "progress" and json.loads(d)["phase"] == "CHECKED" for e, d in evs),
              "the upgrade check is every account's since 0.149.26", evs if st != 200 else evs[:1])
        st, b = admin.post(f"/routers/{r['id']}/system/restart-dataplane", {"confirm": r["name"]})
        check(st == 409 and "#564" in errmsg(b), "a dataplane restart is refused before the box on 0.149.25 to 0.149.31 (prismarouting #564)", b)
        st, b = admin.get(f"/routers/{r['id']}/cgnat/ha?peer_path=/var/lib/prisma-routing/ha-peer.conf")
        check(st == 501 and "0.152.11" in errmsg(b), "a peer copy path is refused on a box before 0.152.11, which would read the default one", b)
        st, b = admin.get(f"/routers/{r['id']}/cgnat/ha")
        check(st == 200 and [x.get("family", 0) for x in b["routers"]] == [0], "a box before 0.153.1 sends family 0 and one router per VRRP id", b.get("routers"))
        st, b = admin.get(f"/routers/{r['id']}/pppoe/sessions")
        check(st == 501 and "0.155.7" in errmsg(b), "a box before the BNG has no PPPoE through its API, and says which release has", b)
        st, b = admin.post(f"/routers/{r['id']}/clear", {"target": "pppoe_all"})
        check(st == 409 and "0.155.9" in errmsg(b), "a PPPoE clear is refused before a box on which no API client may end a session", b)
        st, b = admin.get(f"/routers/{r['id']}/config/typed?areas=pppoe,aaa")
        check(st == 501, "a box before the BNG does not type pppoe and aaa (501: the page says which release does)", b)
        st, b = admin.get(f"/routers/{r['id']}/tunnels")
        check(st == 501, "a box before 0.156.10 has no ListTunnels (501: the page says which release does)", b)
        st, b = admin.get(f"/routers/{r['id']}/config/typed?areas=tunnels")
        check(st == 501, "a box before 0.156.10 does not type tunnels", b)
        st, b = admin.get(f"/routers/{r['id']}/ipsec/pki")
        check(st == 501, "a box before 0.156.12 has no certificate store (501)", b)
        st, b = admin.get(f"/routers/{r['id']}/interfaces")
        check(st == 200 and not any(i.get("dhcp") for i in b["interfaces"]), "a box before 0.156.14 reports no lease", [i["name"] for i in b["interfaces"]])
    finally:
        admin.delete(f"/routers/{r['id']}")
    read_only_checks(admin, args)
    cgnat_operator_checks(admin, args)
    st, b = tls_test(admin, m, "../etc", args.server_name)
    check(st == 422 and "invalid TLS profile" in b["error"]["message"], "profile with ../ is refused", b)


def candidate_expiry_checks(admin, R):
    """prisma-mock-2 closes a candidate idle for 15 s, as the box does after 30 min (#11)."""
    st, c = admin.post(f"{R}/config/candidates")
    check(st == 200, "candidate opened on the short-idle mock", c)
    check(c.get("idle_seconds") == 15 and c.get("expires_at"), "the box says when the candidate expires (Prisma 0.149.18)", c)
    C = f"{R}/config/candidates/{c['candidate_id']}"
    st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["description e2e idle"]})
    check(st == 200, "edit within the idle limit", b)
    time.sleep(17)
    st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mtu 1400"]})
    check(st == 410 and b["error"]["code"] == "candidate_expired" and "idle" in b["error"]["message"],
          "a candidate Prisma closed for idleness answers candidate_expired with the reason, not 'not found'", b)
    st, b = admin.get(f"{C}/compare")
    check(st == 404, "the expired candidate is forgotten by the back", b)


def config_model_checks(admin, R):
    """Structured configuration (#39): the grammar and the running configuration as instances of modes."""
    st, g = admin.get(f"{R}/config/grammar")
    keys = {m["key"] for m in (g or {}).get("modes", [])}
    n = sum(len(gr["statements"]) for m in g["modes"] for gr in m["groups"]) if st == 200 else 0
    check(st == 200 and n > 300 and {"config", "interface <name>", "nat > cgnat > pool <name>", "router bgp <asn>"} <= keys,
          f"the VTY's grammar is served mode by mode ({len(keys)} modes, {n} statements)", sorted(keys)[:10])
    check(g["source"].startswith("box "), f"the grammar comes from the box's GetSchema (Prisma 0.149.20): {g['source']}", g["source"])
    st, t = admin.get(f"{R}/config/tree")
    inst = {i["mode"]: i for i in (t or {}).get("instances", [])}
    pool = inst.get("nat > cgnat > pool <name>")
    check(st == 200 and pool and pool["path"] == ["nat", "cgnat", "pool RFC6598"] and all(l["statement"] for l in pool["lines"]),
          "the running configuration reads as instances, each pool line matched to its statement", pool)
    lines = [l for i in t["instances"] for l in i["lines"]]
    owned = [l for l in lines if l.get("owned")]
    check({l["text"] for l in owned} == {"log syslog informational", "service integrated-vtysh-config"} and all(l["owned"] for l in owned),
          "the box's own lines are marked read only, with the box's reason (TypedConfig.box_owned)", owned)
    mine = [l for l in lines if not l.get("owned")]
    known = sum(1 for l in mine if l["statement"])
    check(known >= len(mine) - 1, f"{known} of {len(mine)} of the operator's lines match a statement of the grammar",
          [l["text"] for l in mine if not l["statement"]])
    st, v = admin.post(f"{R}/config/validate", {"path": ["nat", "cgnat"], "lines": ["timeout udp 300"]})
    check(st == 200 and v["verdicts"][0]["ok"], "the VTY accepts a valid line in a throwaway candidate (ValidateLines)", v)
    st, v = admin.post(f"{R}/config/validate", {"path": ["interface lan0"], "lines": ["mtu 100"]})
    check(st == 200 and not v["verdicts"][0]["ok"] and v["verdicts"][0]["reason"] == "grammar" and v["verdicts"][0]["message"],
          "and refuses a wrong one with its reason, staging nothing", v)
    st, t2 = admin.get(f"{R}/config/tree")
    check(t2["revision"] == t["revision"], "a check changes nothing on the box")
    bs = next(l for l in pool["lines"] if l["text"].startswith("block-size"))
    check(list(bs["values"].values()) == ["256"], "a matched line gives its values, to fill the form", bs)


def routing_form_checks(admin, R):
    """Routing forms (#42, #43): the lines they send are accepted, rendered in their modes and removed by `no`."""
    st, t = admin.get(f"{R}/config/tree")
    inst = {tuple(i["path"]): i for i in (t or {}).get("instances", [])}
    bgp = next((p for p in inst if len(p) == 1 and p[0].startswith("router bgp ")), None)
    check(bgp and (bgp[0], "address-family ipv6 unicast") in inst and ("router static",) in inst and ("router ospf",) in inst
          and ("router ospf6",) in inst, "BGP with its IPv6 family, OSPF, OSPF6 and static routes read as instances", sorted(inst)[:12])
    statics = inst[("router static",)]["lines"]
    check(statics and all(l["statement"] for l in statics), "every static route matches the router static statement", statics)

    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    af4, af6 = [bgp[0], "address-family ipv4 unicast"], [bgp[0], "address-family ipv6 unicast"]
    edits = [
        (list(bgp), ["neighbor 192.0.2.77 remote-as 64777", "neighbor 192.0.2.77 description e2e peer", "neighbor 192.0.2.77 bfd",
                     "neighbor 2001:db8:77::1 remote-as 64777", "bgp router-id 203.0.113.10"]),
        (af4, ["neighbor 192.0.2.77 activate", "neighbor 192.0.2.77 route-map E2E-IN in", "network 198.51.100.0/24",
               "aggregate-address 198.51.100.0/22 summary-only", "redistribute connected"]),
        (af6, ["neighbor 2001:db8:77::1 activate", "network 2001:db8:77::/48"]),
        (["router ospf"], ["network 10.77.0.0/16 area 0.0.0.1", "area 0.0.0.1 stub", "passive-interface wan0",
                           "redistribute static metric 20 metric-type 1"]),
        (["router ospf6"], ["area 0.0.0.2 nssa", "redistribute connected route-map E2E"]),
        (["interface wan0"], ["ip ospf cost 10", "ipv6 ospf6 area 0", "ipv6 ospf6 passive"]),
        (["router static"], ["198.51.100.0/24 next-hop 203.0.113.9 distance 200", "2001:db8:77::/48 next-hop wan0"]),
    ]
    for path, lines in edits:
        st, b = admin.post(f"{C}/edit", {"path": path, "lines": lines})
        check(st == 200, f"the forms' lines are accepted at {' > '.join(path)}", b)
    st, b = admin.post(f"{C}/edit", {"path": ["router static"], "lines": ["198.51.100.0/24 next-hop 2001:db8::1"]})
    check(st == 422 and b["error"]["code"] == "router_rejected" and "family" in b["error"]["message"],
          "a static route through a next hop of the other family is refused", b)

    st, ct = admin.get(f"{R}/config/tree?candidate={cid}")
    ci = {tuple(i["path"]): i for i in (ct or {}).get("instances", [])}
    texts = lambda p: [l["text"] for l in ci.get(tuple(p), {"lines": []})["lines"]]
    check("neighbor 192.0.2.77 description e2e peer" in texts(bgp) and "neighbor 192.0.2.77 activate" in texts(af4)
          and "network 2001:db8:77::/48" in texts(af6), "neighbors render under router bgp and its families", [texts(bgp), texts(af4)])
    check("ipv6 ospf6 area 0" in texts(["interface wan0"]) and "2001:db8:77::/48 next-hop wan0" in texts(["router static"]),
          "interface OSPF lines and static routes render in their modes", texts(["interface wan0"]))
    matched = [l for p in (bgp, af4, af6, ("router ospf",), ("router ospf6",), ("interface wan0",), ("router static",))
               for l in ci.get(tuple(p), {"lines": []})["lines"]]
    # The grammar types a static next hop as an address: the route through an interface is the box's call (#43).
    matched = [l for l in matched if l["text"] != "2001:db8:77::/48 next-hop wan0"]
    check(all(l["statement"] for l in matched), f"all {len(matched)} other routing lines match a statement of the grammar",
          [l["text"] for l in matched if not l["statement"]])

    # A changed single value replaces its line; `no neighbor` takes the neighbor out of every family.
    admin.post(f"{C}/edit", {"path": list(bgp), "lines": ["neighbor 192.0.2.77 remote-as 64778", "no neighbor 2001:db8:77::1"]})
    st, ct = admin.get(f"{R}/config/tree?candidate={cid}")
    ci = {tuple(i["path"]): i for i in (ct or {}).get("instances", [])}
    check([x for x in texts(bgp) if "remote-as" in x and "192.0.2.77" in x] == ["neighbor 192.0.2.77 remote-as 64778"],
          "a new remote-as replaces the old one", texts(bgp))
    check(not any("2001:db8:77::1" in x for p in (bgp, af6) for x in texts(p)), "no neighbor removes it from router bgp and its families",
          [texts(bgp), texts(af6)])
    st, b = admin.post(f"{C}/commit", {"comment": "e2e: routing forms", "confirmed_minutes": 0, "acknowledge_remap": True})
    check(st == 200, "the routing changes commit", b)

    # The live state follows the configuration: a shut-down neighbor is Idle (Admin).
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    admin.post(f"{C}/edit", {"path": list(bgp), "lines": ["neighbor 192.0.2.77 shutdown"]})
    st, b = admin.post(f"{C}/commit", {"comment": "e2e: shut down", "confirmed_minutes": 0})
    check(st == 200, "shutting a neighbor down commits", b)
    st, n = admin.get(f"{R}/bgp")
    peer = next((x for x in (n or {}).get("neighbors", []) if x["peer"] == "192.0.2.77"), None)
    check(peer and peer["state"] == "Idle (Admin)" and peer["remote_as"] == 64778 and peer["description"] == "e2e peer",
          "ListBgpNeighbors shows the configured neighbor, held down by shutdown", peer)

    st, c = admin.post(f"{R}/config/candidates", {"from_revision": 2})
    st, b = admin.post(f"{R}/config/candidates/{c['candidate_id']}/commit",
                       {"comment": "e2e: undo routing", "confirmed_minutes": 0, "acknowledge_remap": True, "acknowledge_diverge": True})
    check(st == 200, "the routing changes are rolled back", b)
    st, n = admin.get(f"{R}/bgp")
    check(not any(x["peer"] == "192.0.2.77" for x in n["neighbors"]), "the neighbor is gone after the rollback", n)


def interface_form_checks(admin, R):
    """Interfaces form (#40): the port and bundle lines it writes are accepted, refused and read back as statements."""
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface wan0"], "lines": [
            "no ipv6 address 2001:db8:100::2/64", "ipv6 address 2001:db8:100::3/64", "vrf 10", "cgnat outside"]})
        check(st == 200, "a port takes an IPv6 address swap, a VRF and its CGNAT side", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface bond7"], "lines": [
            "description e2e bundle", "member wg0", "lacp mode active", "ipv4 address 198.51.100.1/24"]})
        check(st == 200, "interface bond<n> creates a bundle with its members", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface bond8"], "lines": ["member wg0"]})
        check(st == 422 and "already a member of bond7" in b["error"]["message"], "a port joins one bundle at most", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface wan0"], "lines": ["member lan0"]})
        check(st == 422, "member is a bundle statement, refused on a port", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface wan0"], "lines": ["vrf 0"]})
        check(st == 422, "a VRF id out of range is refused by the box too", b)

        st, t = admin.get(f"{R}/config/tree?candidate={c['candidate_id']}")
        inst = {tuple(i["path"]): i for i in (t or {}).get("instances", [])}
        bond, wan = inst.get(("interface bond7",)), inst.get(("interface wan0",))
        check(st == 200 and bond and bond["mode"] == "interface bond<n>" and all(l["statement"] for l in bond["lines"]),
              "the new bundle reads back in the bundle mode, every line a statement", bond)
        texts = {l["text"]: l for l in (wan or {}).get("lines", [])}
        check({"vrf 10", "cgnat outside", "ipv6 address 2001:db8:100::3/64"} <= texts.keys()
              and all(texts[k]["statement"] for k in ["vrf 10", "cgnat outside", "ipv6 address 2001:db8:100::3/64"])
              and "ipv6 address 2001:db8:100::2/64" not in texts,
              "the port's new lines read back as statements, the removed address gone", sorted(texts))
        st, cmp = admin.get(f"{C}/compare")
        d = (cmp or {}).get("diff", "")
        check(st == 200 and "-  ipv6 address 2001:db8:100::2/64" in d and "+  ipv6 address 2001:db8:100::3/64" in d
              and "+ interface bond7" in d and "+  member wg0" in d, "the diff shows the address swap and the new bundle", d)
    finally:
        admin.delete(C)


def mpls_checks(admin, R):
    """MPLS on an interface and `show license` (Prisma 0.161.19, prismarouting #733 and #735; #163)."""
    st, v = admin.get(f"{R}/version")
    check(st == 200 and v.get("license") == "GPL-3.0-or-later" and v.get("source_url", "").startswith("https://")
          and v.get("donate_url", "").startswith("https://"), "GetVersion carries show license: the license, the source and the donation link", v)
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C, T = f"{R}/config/candidates/{cid}", f"{R}/config/typed/{cid}"
    try:
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "mpls": True}, "fields": ["mpls"]})
        check(st == 200 and b["lines"] == ["mpls"] and b["path"] == ["interface lan0"], "SetConfig turns mpls on as a field", b)
        st, t = admin.get(f"{R}/config/typed?areas=interfaces&candidate={cid}")
        lan = next((i for i in (t or {}).get("interfaces", []) if i["name"] == "lan0"), {})
        check(st == 200 and lan.get("mpls") is True, "the candidate reads mpls back as a typed field", lan)
        st, tr = admin.get(f"{R}/config/tree?candidate={cid}")
        inst = {tuple(i["path"]): i for i in (tr or {}).get("instances", [])}
        line = next((l for l in (inst.get(("interface lan0",)) or {}).get("lines", []) if l["text"] == "mpls"), None)
        check(line is not None and line["statement"], "mpls reads back in the tree as a statement of the grammar", line)
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["no mpls"]})
        check(st == 200, "no mpls takes it away, as a line", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mpls ldp"]})
        check(st == 422, "mpls takes no word after it on an interface", b)
        st, g = admin.get(f"{R}/config/grammar")
        text = __import__("json").dumps(g)
        check(st == 200 and "mpls ldp" in text and "labeled-unicast" in text,
              "the structured editor's grammar offers mpls ldp and the labeled-unicast families (0.161.20)", st)
    finally:
        admin.delete(C)
    mpls_screen_checks(admin, R)


def mpls_screen_checks(admin, R):
    """GetMpls and ListRsvpTunnels (Prisma 0.162.2 and 0.162.1, prismarouting #741 and #740; #164), as screens."""
    st, m = admin.get(f"{R}/screens/mpls")
    check(st == 200 and m.get("ldp_unreadable") is True and not m.get("ldp_neighbors") and m.get("labels_unreadable") is not True,
          "GetMpls: with no mpls ldp, ldpd is silent (ldp_unreadable), not 'no neighbour'", m)
    st, r = admin.get(f"{R}/screens/rsvp-tunnels")
    check(st == 200 and not r.get("lsps"), "ListRsvpTunnels: no tunnel, no LSP", r)
    chk, st, b = commit_lines(admin, R, [(["mpls ldp"], ["router-id 192.0.2.1"]), (["mpls traffic-eng tunnel e2e-te"], ["destination 203.0.113.2"])],
                              "e2e: LDP and an RSVP-TE tunnel", acknowledge_diverge=True)
    check(st == 200, "mpls ldp and mpls traffic-eng tunnel are committed as blocks", b)
    try:
        st, m = admin.get(f"{R}/screens/mpls")
        n = (m.get("ldp_neighbors") or [{}])[0]
        check(st == 200 and m.get("ldp_unreadable") is False and n.get("state") == "OPERATIONAL" and m.get("ldp_discovery")
              and any(x["local_label"] == "imp-null" for x in m.get("ldp_bindings", [])) and any(l.get("out_labels") for l in m.get("labels", [])),
              "GetMpls: the neighbour, discovery, bindings (imp-null kept as said) and the label table", m)
        st, r = admin.get(f"{R}/screens/rsvp-tunnels")
        lsps = {l["role"]: l for l in (r or {}).get("lsps", [])}
        head = lsps.get("ingress", {})
        check(st == 200 and head.get("name") == "e2e-te" and head.get("destination") == "203.0.113.2" and head.get("state") == "up"
              and lsps.get("transit", {}).get("label_out") == 3, "ListRsvpTunnels: the tunnel's head LSP, and a transit popping (label 3)", r)
    finally:
        chk, st, b = commit_lines(admin, R, [([], ["no mpls ldp", "no mpls traffic-eng tunnel e2e-te"])], "e2e: LDP and the tunnel removed", acknowledge_diverge=True)
        check(st == 200, "the MPLS blocks are removed", b)
    st, m = admin.get(f"{R}/screens/mpls")
    check(st == 200 and m.get("ldp_unreadable") is True, "with mpls ldp removed, ldpd is silent again", m)
    segment_checks(admin, R)
    flowspec_checks(admin, R)


def segment_checks(admin, R):
    """ListSegments and ListSegmentMacs (Prisma 0.163.3, prismarouting #758; #178): layer-2 segments
    over VXLAN, and the MAC addresses heard in one."""
    st, s = admin.get(f"{R}/screens/segments")
    check(st == 200 and s.get("segments") == [] and s.get("unreadable") is False, "ListSegments: no segment configured, and the dataplane answered", s)
    st, b = admin.get(f"{R}/segments/e2e-l2/macs")
    check(st == 404, "ListSegmentMacs: a name no segment has is 404, not an empty list", b)
    chk, st, b = commit_lines(admin, R, [(["segment e2e-l2"], ["vni 4100", "source 192.0.2.1", "remote 198.51.100.2", "remote 203.0.113.3", "interface lan0", "interface e2e-nope0"])],
                              "e2e: a layer-2 segment", acknowledge_diverge=True)
    check(st == 200, "segment e2e-l2 is committed as a block", b)
    try:
        st, s = admin.get(f"{R}/screens/segments")
        g = next((x for x in (s or {}).get("segments", []) if x["name"] == "e2e-l2"), {})
        ports = {p["interface"]: p["in_dataplane"] for p in g.get("ports", [])}
        check(st == 200 and g.get("vni") == 4100 and g.get("source") == "192.0.2.1" and g.get("mac_limit") == 4096 and g.get("in_dataplane") is True,
              "ListSegments: the segment's VNI, source, MAC limit (4096 unsaid), in the dataplane", g)
        check(ports == {"lan0": True, "e2e-nope0": False}, "a port that does not exist is configured and not in the dataplane", ports)
        check(len(g.get("remotes", [])) == 2 and all(r["in_dataplane"] and r["rx_packets"] > 0 for r in g["remotes"]),
              "both far ends are in the dataplane, with their packets", g.get("remotes"))
        st, m = admin.get(f"{R}/segments/e2e-l2/macs")
        behind = sorted(("port" if x["interface"] else "remote") for x in (m or {}).get("macs", []))
        check(st == 200 and m.get("found") is True and behind == ["port", "remote", "remote"], "ListSegmentMacs: a MAC behind the port and one behind each far end", m)
        st, c = admin.post(f"{R}/config/candidates")
        C = f"{R}/config/candidates/{c['candidate_id']}"
        st, b = admin.post(f"{C}/edit", {"path": ["segment e2e-l2"], "lines": ["vni 0"]})
        check(st == 422, "a VNI out of 1-16777214 is refused where it is typed", b)
        admin.delete(C)
    finally:
        chk, st, b = commit_lines(admin, R, [([], ["no segment e2e-l2"])], "e2e: the segment removed", acknowledge_diverge=True)
        check(st == 200, "the segment is removed", b)
    st, s = admin.get(f"{R}/screens/segments")
    check(st == 200 and not s.get("segments"), "with the segment removed, ListSegments lists none", s)


def flowspec_checks(admin, R):
    """ListFlowspecRules and the flowspec statements (Prisma 0.162.4 and 0.162.5, prismarouting #730; #165), its
    validation and counters (0.162.9 and 0.162.10, #169), a peer's own limit and the record (0.162.12, #171)."""
    st, f = admin.get(f"{R}/screens/flowspec")
    check(st == 200 and f.get("unreadable") is not True and not f.get("rules"), "ListFlowspecRules: no accepted peer, no rule", f)
    chk, st, b = commit_lines(admin, R, [([], ["flowspec peer 192.0.2.2", "flowspec maximum-rules 500"])], "e2e: a FlowSpec peer", acknowledge_diverge=True)
    check(st == 200, "flowspec peer and flowspec maximum-rules are committed", b)
    try:
        st, f = admin.get(f"{R}/screens/flowspec")
        rules = (f or {}).get("rules", [])
        check(st == 200 and rules and all(r["state"] == "received" and r["peer"] == "192.0.2.2" for r in rules)
              and all(r["dataplane"] == "enforceable" for r in rules),
              "ListFlowspecRules: with no flowspec interface the peer's rules are only received, each enforceable (0.162.10)", f)
        rate = next((r for r in rules if r["action"].startswith("rate ")), {})
        redirect = next((r for r in rules if r["action"].startswith("redirect")), {})
        check(rate.get("dataplane") == "enforceable" and redirect.get("dataplane") == "enforceable" and not any(r.get("counted") for r in rules),
              "0.162.10: a rate limit with a packet length and a redirect to a VRF are enforceable; a rule only received is not counted", rules)
        chk, st, b = commit_lines(admin, R, [([], ["flowspec interface wan0"])], "e2e: FlowSpec enforced on wan0", acknowledge_diverge=True)
        check(st == 200, "flowspec interface is committed", b)
        st, f = admin.get(f"{R}/screens/flowspec")
        rules = (f or {}).get("rules", [])
        enforced = [r for r in rules if r["state"] == "enforced"]
        check(st == 200 and enforced and all(r["dataplane"] == "enforced on the dataplane" and r["counted"] and r["packets"] >= r["dropped"] for r in enforced)
              and any(r["dropped"] > 0 for r in enforced),
              "ListFlowspecRules: with a flowspec interface the enforced rules say what they matched and dropped (0.162.10)", f)
        redirect = next((r for r in rules if r["action"].startswith("redirect")), {})
        check(redirect.get("state") == "refused" and "rt redirect import" in redirect.get("dataplane", "") and not redirect.get("counted"),
              "a redirect with no VRF that has rt redirect import is refused by name, and not counted", redirect)
        unrouted = next((r for r in rules if "198.51.100.0/24" in r["rule"]), {})
        check(unrouted.get("state") == "refused" and "route" in unrouted.get("dataplane", ""),
              "0.162.9: a rule for a destination its peer does not route is refused (RFC 8955 section 6)", unrouted)
        chk, st, b = commit_lines(admin, R, [([], ["flowspec peer 192.0.2.2 validation off"])], "e2e: FlowSpec validation off", acknowledge_diverge=True)
        check(st == 200, "flowspec peer validation off is committed", b)
        st, f = admin.get(f"{R}/screens/flowspec")
        rules = (f or {}).get("rules", [])
        unrouted = next((r for r in rules if "198.51.100.0/24" in r["rule"]), {})
        check(unrouted.get("state") == "enforced" and len({r["rule"] for r in rules}) == len(rules),
              "with validation off the peer is taken at its word, and its rules are listed once", rules)
        # A peer's own limit (0.162.12, #171): the first enforced ones stay, the rest are refused by name.
        chk, st, b = commit_lines(admin, R, [([], ["flowspec peer 192.0.2.2 maximum-rules 1"])], "e2e: FlowSpec peer limit", acknowledge_diverge=True)
        check(st == 200, "flowspec peer maximum-rules is committed", b)
        st, f = admin.get(f"{R}/screens/flowspec")
        rules = (f or {}).get("rules", [])
        check(st == 200 and sum(r["state"] == "enforced" for r in rules) == 1
              and any(r["dataplane"] == "more than 1 rules from 192.0.2.2" and not r["counted"] for r in rules),
              "0.162.12: a peer's maximum-rules enforces its first rules and refuses the rest by name", rules)
        st, ev = admin.get(f"{R}/events?kind=flowspec&last=0")
        check(st == 200 and ev.get("events") and all(e["kind"] == "flowspec" for e in ev["events"]),
              "0.162.12: the box log records FlowSpec rules (kind flowspec)", ev)
        st, c = admin.post(f"{R}/config/candidates")
        C = f"{R}/config/candidates/{c['candidate_id']}"
        try:
            st, b = admin.post(f"{C}/edit", {"path": [], "lines": ["flowspec maximum-rules 0"]})
            check(st != 200, "flowspec maximum-rules 0 is refused", b)
        finally:
            admin.delete(C)
    finally:
        chk, st, b = commit_lines(admin, R, [([], ["no flowspec interface wan0", "no flowspec peer 192.0.2.2", "no flowspec maximum-rules 500"])],
                                  "e2e: FlowSpec removed", acknowledge_diverge=True)
        check(st == 200, "the flowspec statements are removed", b)
    st, f = admin.get(f"{R}/screens/flowspec")
    check(st == 200 and not f.get("rules"), "with the peer removed, no FlowSpec rule", f)


TYPED_SECRET = "e2e-Secret-46"


def errmsg(b):
    """The refusal's message and its diagnostics' messages, as one text."""
    e = (b or {}).get("error") or {}
    return " ".join([e.get("message", "")] + [d.get("message", "") for d in (e.get("diagnostics") or {}).get("items", [])])


def typed_form_checks(admin, R):
    """The configuration as fields (Prisma 0.149.20/0.149.22, #46): GetConfig, SetConfig and
    DeleteConfig through the back end, staged in a candidate like Edit, a BGP password never shown."""
    st, t = admin.get(f"{R}/config/typed")
    check(st == 200 and t["source"] == "running" and t["interfaces"] and t["pools"] and t["logging"]["collectors"]
          and t["static_routes"] and t["bgp"] and t["ospf"] and t["ospf6"] and t["interface_routing"],
          "GetConfig answers every area, the routing half included (Prisma 0.149.22)", sorted(k for k, v in (t or {}).items() if v))
    st, t = admin.get(f"{R}/config/typed?areas=static,bgp")
    check(st == 200 and t["static_routes"] and t["bgp"] and not t["interfaces"] and not t["pools"],
          "GetConfig with areas answers only those", sorted(k for k, v in (t or {}).items() if v))
    bgp = t["bgp"][0]
    check(bgp["asn"] == "65000" and bgp["default_ipv4_unicast"] and any(n["address"] == "203.0.113.9" for n in bgp["neighbors"]),
          "the BGP process reads typed: its asn, neighbors and default ipv4-unicast", bgp)
    st, b = admin.get(f"{R}/config/typed?areas=nope")
    check(st == 422, "an unknown area is refused before the box", b)

    revisions = lambda: len(admin.get(f"{R}/config/revisions")[1]["revisions"])
    before = revisions()
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    T = f"{R}/config/typed/{cid}"
    try:
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "mtu": 9000}, "fields": []})
        check(st == 422 and "empty mask" in b["error"]["message"], "a SetConfig without fields is refused: an empty mask sets every field", b)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "mtu": 9000}, "fields": ["mtu"]})
        check(st == 200 and b["lines"] == ["mtu 9000"] and b["path"] == ["interface lan0"],
              "SetConfig sets only the field named and answers the lines it staged (the description is kept)", b)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "mtu": 100}, "fields": ["mtu"]})
        check(st == 422 and b["error"]["code"] == "router_rejected", "a value the VTY refuses is refused as at the prompt", b)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "colour": 1}, "fields": ["colour"]})
        check(st == 422 and (b["error"].get("diagnostics") or {}).get("reason") == "usage", "an unknown field is REASON_USAGE", b)
        st, b = admin.post(f"{T}/set", {"pool": {"name": "E2E46", "prefix_inside": ["10.46.0.0/16"], "prefix_outside": ["198.51.100.32/28"],
                                                   "block_size": 512, "algs": {"sip": False}}, "fields": ["prefix_inside", "prefix_outside", "block_size", "algs"]})
        check(st == 200 and b["path"] == ["nat", "cgnat", "pool E2E46"] and "block-size 512" in b["lines"] and "alg sip off" in b["lines"],
              "a new pool is set as fields", b)
        # NAT64 under nat > nat64 (Prisma 0.151.0, #68; #59): IPv6 inside, a subscriber prefix length.
        st, b = admin.post(f"{T}/set", {"nat64_pool": {"name": "E2E64", "prefix_inside": ["2001:db8:1200::/40"], "prefix_outside": ["198.51.100.48/28"],
                                                         "subscriber_length": 56, "nat64_prefix": "2001:db8:64::/96", "mode": "bpa"},
                                        "fields": ["prefix_inside", "prefix_outside", "subscriber_length", "nat64_prefix", "mode"]})
        check(st == 200 and b["path"] == ["nat", "nat64", "pool E2E64"] and "prefix-inside 2001:db8:1200::/40" in b["lines"]
              and "subscriber-length 56" in b["lines"] and "nat64-prefix 2001:db8:64::/96" in b["lines"], "a NAT64 pool is set as fields under nat > nat64", b)
        st, b = admin.post(f"{T}/set", {"pool": {"name": "E2E64X", "prefix_inside": ["2001:db8:1300::/40"]}, "fields": ["prefix_inside"]})
        check(st == 422 and "nat > nat64" in errmsg(b), "an IPv6 inside prefix is refused on a CGNAT pool (0.151.0)", b)
        st, b = admin.post(f"{T}/set", {"pool": {"name": "E2E64"}, "fields": ["block_size"]})
        check(st == 422 and "is a pool under 'nat64'" in errmsg(b), "a NAT64 pool's name is refused as a CGNAT pool", b)
        st, b = admin.post(f"{T}/set", {"pool": {"name": "E2E46", "mode": "dynamic"}, "fields": ["mode"]})
        check(st == 422 and "bpa" in errmsg(b), "mode dynamic is refused: it is mode bpa (#573)", b)
        # BFD as fields (Prisma 0.150.12, #67): a profile, a session naming it, then removed.
        st, b = admin.post(f"{T}/set", {"bfd_profile": {"name": "e2e-fast", "timers": {"receive_interval_ms": 100, "transmit_interval_ms": 100, "detect_multiplier": 3}},
                                        "fields": ["timers.receive_interval_ms", "timers.transmit_interval_ms", "timers.detect_multiplier"]})
        check(st == 200 and b["path"] == ["bfd", "profile e2e-fast"] and "receive-interval 100" in b["lines"], "a BFD profile is set as fields", b)
        st, b = admin.post(f"{T}/set", {"bfd_peer": {"address": "192.0.2.46", "interface": "lan0", "profile": "e2e-fast"}, "fields": ["profile"]})
        check(st == 200 and b["path"] == ["bfd", "peer 192.0.2.46 interface lan0"] and "profile e2e-fast" in b["lines"], "a BFD session is set as fields, naming the profile", b)
        st, b = admin.post(f"{T}/set", {"bfd_peer": {"address": "192.0.2.46", "timers": {"colour": 1}}, "fields": ["timers.colour"]})
        check(st == 422 and (b["error"].get("diagnostics") or {}).get("reason") == "usage", "an unknown BFD timer is REASON_USAGE", b)
        st, cb = admin.get(f"{R}/config/typed?areas=bfd&candidate={cid}")
        bp = next((p for p in cb.get("bfd_peers", []) if p["address"] == "192.0.2.46"), {})
        bf = next((p for p in cb.get("bfd_profiles", []) if p["name"] == "e2e-fast"), {})
        check(bp.get("profile") == "e2e-fast" and bp.get("interface") == "lan0" and (bf.get("timers") or {}).get("receive_interval_ms") == 100,
              "the candidate reads BFD typed with what was set", [bp, bf])
        st, b = admin.post(f"{T}/delete", {"area": "bfd", "bfd_peer": {"address": "192.0.2.46", "interface": "lan0"}})
        check(st == 200 and b["lines"] == ["no peer 192.0.2.46 interface lan0"], "a BFD session is removed with DeleteConfig", b)
        st, b = admin.post(f"{T}/delete", {"area": "bfd", "name": "e2e-fast"})
        check(st == 200 and b["lines"] == ["no profile e2e-fast"], "a BFD profile is removed with DeleteConfig", b)
        # PREF64 (Prisma 0.150.2, #61): a prefix a NAT64 pool translates, on an interface that advertises.
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "pref64": ["2001:db8:64::/96"]}, "fields": ["pref64"]})
        check(st == 200 and b["lines"] == ["ipv6 nd nat64 2001:db8:64::/96"], "PREF64 is set as a field on an advertising interface", b)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "pref64": ["2001:db8:65::/96"]}, "fields": ["pref64"]})
        check(st == 422 and "no NAT64 pool translates" in errmsg(b), "a PREF64 no NAT64 pool translates is refused in the box's words", b)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "lan0", "pref64": ["2001:db8:64::/96"], "router_advertisements": False},
                                        "fields": ["pref64", "router_advertisements"]})
        check(st == 422 and "router advertisements" in errmsg(b), "PREF64 without router advertisements is refused", b)
        st, b = admin.post(f"{T}/set", {"nat64_pool": {"name": "E2E64", "algs": {"sip": True}}, "fields": ["algs"]})
        check(st == 422 and "NAT64" in errmsg(b), "an ALG other than FTP on a NAT64 pool is refused in the box's words", b)
        st, b = admin.post(f"{T}/set", {"nat64_pool": {"name": "E2E64", "algs": {"ftp": True}}, "fields": ["algs"]})
        check(st == 200 and "alg ftp on" in b["lines"], "FTP through a NAT64 pool is taken (Prisma 0.150.1, #60)", b)
        st, b = admin.post(f"{T}/set", {"logging": {"collectors": [{"transport": "tcp", "configured": True, "collector": "192.0.2.46", "port": 4746}]},
                                        "fields": ["collectors"]})
        check(st == 200 and b["lines"] == ["logging tcp 192.0.2.46 port 4746"], "a collector is set as fields", b)
        st, b = admin.post(f"{T}/set", {"static_route": {"prefix": "198.51.100.0/24", "next_hop": "203.0.113.9", "distance": 200, "description": "e2e 46"},
                                        "fields": ["distance", "description"]})
        check(st == 200 and b["lines"] == ["198.51.100.0/24 next-hop 203.0.113.9 distance 200 description e2e 46"], "a static route is set as one line", b)
        st, b = admin.post(f"{T}/set", {"static_route": {"prefix": "10.0.0.0/8", "next_hop": "203.0.113.9", "vrf": "blue"}, "fields": ["distance"]})
        check(st == 422 and (b["error"].get("diagnostics") or {}).get("reason") == "usage", "a VRF's static route is refused with REASON_USAGE", b)
        nb = {"asn": "65000", "neighbor": {"address": "192.0.2.46", "remote_as": "64746", "description": "e2e typed"}, "password": TYPED_SECRET,
              "families": [{"afi": "ipv4", "safi": "unicast", "settings": {"activate": True, "route_map_in": "E2E-IN", "route_map_out": "E2E-OUT"}}]}
        st, b = admin.post(f"{T}/set", {"bgp_neighbor": nb, "fields": ["remote_as", "description", "password", "families"]})
        check(st == 200 and b["lines"][0] == "neighbor 192.0.2.46 remote-as 64746" and "neighbor 192.0.2.46 password <set, not shown>" in b["lines"]
              and "address-family ipv4 unicast" in b["lines"] and " neighbor 192.0.2.46 route-map E2E-OUT out" in b["lines"],
              "a BGP neighbor is set as fields: router level first, then its family entered and left", b)
        check(TYPED_SECRET not in json.dumps(b), "the reply never echoes the password")
        st, b = admin.post(f"{T}/set", {"bgp_neighbor": {**nb, "password": ""}, "fields": ["password"]})
        check(st == 200 and b["lines"] == [], "an empty password, even named, never clears the one set", b)

        st, ct = admin.get(f"{R}/config/typed?areas=bgp,static,pools,nat64&candidate={cid}")
        n = next((x for x in ct["bgp"][0]["neighbors"] if x["address"] == "192.0.2.46"), None)
        fam = next(f for f in ct["bgp"][0]["families"] if f["afi"] == "ipv4")
        nf = next((x for x in fam["neighbors"] if x["neighbor"] == "192.0.2.46"), None)
        check(ct["source"] == "candidate" and n and n["password_set"] and nf and nf["route_map_in"] == "E2E-IN" and nf["route_map_out"] == "E2E-OUT"
              and any(p["name"] == "E2E46" for p in ct["pools"]), "the candidate reads typed with what was set: password_set, both route maps", [n, nf])
        p64 = next((p for p in ct.get("nat64_pools", []) if p["name"] == "E2E64"), {})
        check(p64.get("subscriber_length") == 56 and p64.get("nat64_prefix") == "2001:db8:64::/96" and not any(p["name"] == "E2E64" for p in ct["pools"]),
              "the NAT64 pool reads back in the nat64 area, not among the CGNAT pools (#68)", p64)
        check(TYPED_SECRET not in json.dumps(ct), "a password is never read back")
        st, cmp = admin.get(f"{R}/config/candidates/{cid}/compare")
        d = cmp["diff"]
        added = [l[1:].strip() for l in d.splitlines() if l.startswith("+")]
        check({"mtu 9000", "pool E2E46", "neighbor 192.0.2.46 password <set, not shown>"} <= set(added) and TYPED_SECRET not in d,
              "the typed edits are in the candidate's diff like any edit, the password masked", d)
        st, chk = admin.post(f"{R}/config/candidates/{cid}/check")
        check(st == 200 and chk["passed"], "the candidate with typed edits passes the check", chk)
        st, b = admin.post(f"{R}/config/candidates/{cid}/commit", {"comment": "e2e: typed forms", "confirmed_minutes": 0})
        check(st == 200, "the typed edits commit", b)
        st, aud = admin.get(f"/audit?action=config.commit&limit=5")
        check(TYPED_SECRET not in json.dumps(aud), "the commit's diff in the log carries no password")

        st, c = admin.post(f"{R}/config/candidates")
        cid = c["candidate_id"]
        T = f"{R}/config/typed/{cid}"
        st, b = admin.post(f"{T}/delete", {"area": "bgp", "name": "192.0.2.46", "asn": "65000"})
        lines = b.get("lines", []) if st == 200 else []
        check(st == 200 and lines[0] == "address-family ipv4 unicast" and lines[-1] == "no neighbor 192.0.2.46 remote-as 64746"
              and "no neighbor 192.0.2.46" not in lines and "no neighbor 192.0.2.46 password <set, not shown>" in lines,
              "DeleteConfig removes the neighbor statement by statement, family first and remote-as last, never a bare no neighbor", b)
        check(TYPED_SECRET not in json.dumps(b), "the removal's lines mask the password too")
        # A peer-group its members still name is refused, nothing staged (Prisma 0.149.23).
        admin.post(f"{R}/config/candidates/{cid}/edit", {"path": ["router bgp 65000"], "lines": [
            "neighbor E2E-GROUP peer-group", "neighbor E2E-GROUP remote-as 64746", "neighbor 192.0.2.47 peer-group E2E-GROUP"]})
        st, b = admin.post(f"{T}/delete", {"area": "bgp", "name": "E2E-GROUP", "asn": "65000"})
        check(st == 422 and (b["error"].get("diagnostics") or {}).get("reason") == "grammar" and "192.0.2.47" in errmsg(b),
              "removing a peer-group a member still names is refused, the message naming the member", b)
        st, b = admin.post(f"{R}/config/candidates/{cid}/edit", {"path": ["router bgp 65000"], "lines": ["no neighbor E2E-GROUP"]})
        check(st == 422 and "192.0.2.47" in errmsg(b), "and so is its bare no neighbor as a line", b)
        admin.post(f"{R}/config/candidates/{cid}/edit", {"path": ["router bgp 65000"], "lines": ["no neighbor 192.0.2.47", "no neighbor E2E-GROUP"]})
        st, b = admin.post(f"{T}/delete", {"area": "static", "prefix": "198.51.100.0/24", "next_hop": "203.0.113.9"})
        check(st == 200 and b["lines"] == ["no 198.51.100.0/24 next-hop 203.0.113.9 distance 200 description e2e 46"], "a static route is removed by prefix and next hop", b)
        st, b = admin.post(f"{T}/delete", {"area": "pools", "name": "E2E46"})
        check(st == 200 and b["lines"] == ["no pool E2E46"], "a pool is removed with DeleteConfig", b)
        st, chk = admin.post(f"{R}/config/candidates/{cid}/check")
        check(chk["remap"] and chk["diverge"], "the gates still apply to typed removals (remap for the pool, diverge for the neighbor)", chk)
        st, b = admin.post(f"{R}/config/candidates/{cid}/commit", {"comment": "e2e: typed removal", "acknowledge_remap": True, "acknowledge_diverge": True})
        check(st == 200, "the typed removals commit once acknowledged", b)
        st, running = admin.get(f"{R}/config/running")
        check("neighbor 192.0.2.46" not in running["text"] and "E2E46" not in running["text"] and "198.51.100.0/24 next-hop" not in running["text"],
              "the neighbor, the pool and the route are gone", running["text"])
    finally:
        admin.delete(f"{R}/config/candidates/{cid}")
        # Back to the configuration before these commits, even when a check failed.
        made = revisions() - before
        if made:
            st, c = admin.post(f"{R}/config/candidates", {"from_revision": made})
            admin.post(f"{R}/config/candidates/{c['candidate_id']}/commit",
                       {"comment": "e2e: undo typed", "acknowledge_remap": True, "acknowledge_diverge": True})
    st, running = admin.get(f"{R}/config/running")
    check("mtu 9000" not in running["text"] and "logging tcp" not in running["text"], "configuration back to before the typed checks")


def syslog_guard_checks(admin, R):
    """The syslog disable guard (Prisma before 0.149.8, #31), on the line-only mock: the main
    mock reports 0.151.13 since #74."""
    st, revs3 = admin.get(f"{R}/config/revisions")
    st, c3 = admin.post(f"{R}/config/candidates")
    C3 = f"{R}/config/candidates/{c3['candidate_id']}"
    st, b = admin.post(f"{C3}/edit", {"path": ["nat", "cgnat"], "lines": ["logging syslog disable"]})
    check(st == 200, "logging syslog disable applied to a candidate", b)
    st, b = admin.post(f"{C3}/commit", {"comment": "e2e: syslog disable"})
    check(st == 409 and "0.149.8" in b["error"]["message"] and "never enabled" in b["error"]["message"],
          "disabling a never-enabled syslog on a box before 0.149.8 is refused with the reason", b)
    st, revs4 = admin.get(f"{R}/config/revisions")
    check(len(revs4["revisions"]) == len(revs3["revisions"]), "nothing was committed")
    admin.delete(C3)


def line_fallback_checks(admin, args):
    """A box without the typed calls (MOCK_NO_TYPED, prisma-mock-lines): the back end answers 501
    and the forms keep writing lines, which still work (#46)."""
    st, r = admin.post("/routers", {"name": f"e2e-lines-{uuid.uuid4().hex[:6]}", "api_url": args.lines_mock})
    check(st == 201, "router on the mock without the typed configuration registered", r)
    R = f"/routers/{r['id']}"
    try:
        wait_for(lambda: (lambda s: (bool(s) and s[0]["online"], s))([x for x in admin.get("/routers/status")[1] if x["id"] == r["id"]]),
                 "the line-only mock is online")
        st, b = admin.get(f"{R}/config/typed?areas=interfaces")
        check(st == 501 and b["error"]["code"] == "router_unimplemented", "GetConfig answers 501 there: the forms use lines", b)
        st, c = admin.post(f"{R}/config/candidates")
        C = f"{R}/config/candidates/{c['candidate_id']}"
        st, b = admin.post(f"{R}/config/typed/{c['candidate_id']}/set", {"interface": {"name": "lan0", "mtu": 9000}, "fields": ["mtu"]})
        check(st == 501, "and SetConfig too", b)
        st, b = admin.post(f"{C}/edit", {"path": ["router bgp 65000"], "lines": ["neighbor 192.0.2.47 remote-as 64747"]})
        check(st == 200, "a line edit still works on it", b)
        st, b = admin.post(f"{C}/edit", {"path": ["nat", "nat64", "pool E2E64L"],
                                         "lines": ["prefix-inside 2001:db8:1300::/40", "prefix-outside 198.51.100.80/28", "subscriber-length 56"]})
        check(st == 200, "a NAT64 pool is written as lines too (#59)", b)
        st, cmp = admin.get(f"{C}/compare")
        check(any(l.startswith("+") and l[1:].strip() == "neighbor 192.0.2.47 remote-as 64747" for l in cmp["diff"].splitlines()), "and reaches the diff", cmp)
        # A box before 0.159.0 ignores `at` and would commit at once (#117): never sent there.
        rev = admin.get(f"{R}/config/running")[1]["revision"]
        st, b = admin.post(f"{C}/commit", {"at": "in 2 hours"})
        check(st == 501 and "0.159.0" in errmsg(b), "a scheduled change is refused on a box before 0.159.0, which would apply it at once", b)
        check(admin.get(f"{R}/config/running")[1]["revision"] == rev, "and nothing was applied", rev)
        admin.delete(C)
        syslog_guard_checks(admin, R)
        st, b = admin.get(f"{R}/events")
        check(st == 501, "a box before 0.151.14 has no ListEvents: 501, the card not shown", b)
        st, b = admin.get(f"{R}/transceivers")
        check(st == 501, "a box before 0.151.15 has no ListTransceivers: 501, the card not shown", b)
        st, b = admin.get(f"{R}/interfaces/drops")
        check(st == 501, "a box before 0.158.10 has no GetInterfaceDrops: 501, the card not shown", b)
        st, b = admin.get(f"{R}/system/load?seconds=1")
        check(st == 501, "a box before 0.158.11 has no GetSystemLoad: 501, the headroom not offered", b)
        st, b = admin.get(f"{R}/schedule")
        check(st == 501, "a box before 0.159.0 has no GetSchedule: 501, the card not shown", b)
        st, sy = admin.get(f"{R}/system")
        check(st == 200 and not sy.get("management"), "a box before 0.152.4 reports no management state: the card not shown", sy.get("management"))
        check(not sy.get("cpu_topology") and not sy.get("cpu_usage"), "a box before 0.152.9 reports no CPU topology or usage", sy)
        st, b = admin.get(f"{R}/config/typed?areas=policy,frr_lists")
        check(st == 501, "it does not type the lists either: the policy pages say so", b)
        st, h = admin.get(f"{R}/cpu-history?minutes=60")
        rows = (h or {}).get("samples", [])
        check(st == 200 and rows and all(not x.get("cpus") and x.get("workers") for x in rows),
              "its cpu-history has the workers only: the card falls back to them", h)
        st, evs = sse_until(admin, f"{R}/events/watch", lambda evs: any(e == "error" for e, _ in evs), timeout=10)
        check(any(e == "error" for e, _ in (evs if st == 200 else [])) or st == 501, "a box before 0.152.2 has no WatchEvents: the watch ends with the refusal", evs)
        s = next(x for x in admin.get("/routers/status")[1] if x["id"] == r["id"])
        check(s.get("system_service") is None, "a box before 0.149.25 has no SystemService: the clears are not offered", s)
        st, b = admin.post(f"{R}/clear", {"target": "interface_counters"})
        check(st == 501, "and Clear answers 501 there", b)
        st, b = sse(admin, f"{R}/logging/watch?seconds=3")
        check(st == 501, "and WatchLogging too", b)
        st, b = admin.get(f"{R}/cgnat/drops")
        check(st == 501, "and the typed show cgnat screens (0.150.3) too", b)
        st, b = admin.get(f"{R}/screens/hardware")
        check(st == 501, "and the 0.150.6 screens too", b)
    finally:
        admin.delete(R)


def clear_checks(admin, R, router_id):
    """OperationalService.Clear (Prisma 0.149.25, #48): each target reaches the box, refusals keep
    the box's words, and every clear is in the change log."""
    status = next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    check(status.get("system_service") == "serving", "the fleet status says the box has SystemService (and Clear)", status)
    lat = status.get("latency_ms")
    check(isinstance(lat, (int, float)) and 0 < lat < 50 and round(lat, 3) == lat,
          f"the latency is the ICMP ping to the router's address, to the microsecond ({lat} ms) (#120)", status)
    check(isinstance(status.get("api_round_trip_ms"), int) and isinstance(status.get("status_read_ms"), int)
          and status["api_round_trip_ms"] <= status["status_read_ms"] and status.get("slowest_call") in ("GetVersion", "GetSystem", "GetSessionsSummary"),
          "the API's round trip stays apart, with the status read and the call that answered last (#112)",
          {k: status.get(k) for k in ("api_round_trip_ms", "status_read_ms", "slowest_call")})
    peer = admin.get(f"{R}/bgp")[1]["neighbors"][0]["peer"]
    st, b = admin.post(f"{R}/clear", {"target": "bgp", "name": peer, "bgp": "soft_in"})
    check(st == 200 and b["command"] == f"clear ip bgp {peer} soft in", "a soft-in BGP clear reaches the box, which says the command", b)
    st, b = admin.post(f"{R}/clear", {"target": "bgp", "name": peer, "bgp": "hard"})
    n = next(n for n in admin.get(f"{R}/bgp")[1]["neighbors"] if n["peer"] == peer)
    check(st == 200 and n["uptime_seconds"] < 30, "a hard clear restarts the session", n)
    for target, name in [("interface_counters", ""), ("cgnat_subscriber", "100.64.0.10"), ("ospf_process", ""),
                         ("ospf_neighbor", "192.168.10.2"), ("isis_adjacency", "")]:
        st, b = admin.post(f"{R}/clear", {"target": target, "name": name})
        check(st == 200 and b["command"].startswith("clear "), f"Clear {target} reaches the box", b)
    st, b = admin.post(f"{R}/clear", {"target": "bgp", "name": "192.0.2.254"})
    check(st >= 400 and "Unknown neighbor" in errmsg(b), "an unknown neighbor is refused (FAILED_PRECONDITION) with the box's words", b)
    st, b = admin.post(f"{R}/clear", {"target": "interface_counters", "name": "two words"})
    check(st == 400 or st == 422, "a name that is not one word is refused (INVALID_ARGUMENT)", b)
    st, b = admin.post(f"{R}/clear", {"target": "everything"})
    check(st == 422 and b["error"]["code"] == "invalid", "an unknown target is refused before the box", b)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.clear&limit=20")
    items = audit["items"]
    check(any(e["success"] and e["details"].get("command") == f"clear ip bgp {peer} soft in" for e in items)
          and any(not e["success"] for e in items), "every clear is in the change log, refused ones too", items[:3])


def sse(client, path, body=None):
    """A Server-Sent Events body read to its end: (status, [(event, data)]) or (status, error JSON)."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(client.base + "/api" + path, data=data, method="GET" if body is None else "POST")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with client.opener.open(req, timeout=60) as r:
            out, event, data = [], "message", []
            for raw in r:
                line = raw.decode().rstrip("\n")
                if not line:
                    if data:
                        out.append((event, "\n".join(data)))
                    event, data = "message", []
                elif line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip(" "))
            return r.status, out
    except urllib.error.HTTPError as e:
        raw = e.read()
        return e.code, (json.loads(raw) if raw else None)


def sse_until(client, path, done, timeout=30, on_open=None):
    """Reads a Server-Sent Events stream until `done(events)` holds or `timeout` passes, then
    closes it. `on_open(events)` runs once per event, for triggers. Returns (status, events)."""
    import socket
    req = urllib.request.Request(client.base + "/api" + path)
    out, event, data = [], "message", []
    try:
        r = client.opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raw = e.read()
        return e.code, (json.loads(raw) if raw else None)
    end = time.time() + timeout
    try:
        while time.time() < end and not done(out):
            try:
                raw = r.readline()
            except (socket.timeout, TimeoutError):
                break
            if not raw:
                break
            line = raw.decode().rstrip("\n")
            if not line:
                if data:
                    out.append((event, "\n".join(data)))
                    if on_open:
                        on_open(out)
                event, data = "message", []
            elif line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].lstrip(" "))
    finally:
        r.close()
    return 200, out


def bfd_checks(admin, R):
    """BFD sessions, typed and live (Prisma 0.150.10, #66)."""
    st, b = admin.get(f"{R}/screens/bfd-sessions")
    s = next((x for x in (b or {}).get("sessions", []) if x["peer"] == "192.168.10.2"), None)
    check(st == 200 and s and s["state"] == "UP" and s["detect_multiplier"] == 3 and b.get("text"),
          "BFD sessions read as fields: the state by name, the timers", b)
    triggered = []
    def flip(evs):
        if not triggered and any(json.loads(d)["kind"] == "INITIAL" for e, d in evs if e == "bfd"):
            triggered.append(1)
            admin.post(f"{R}/show", {"command": "mock bfd down 192.168.10.2"})
    changed = lambda evs: any(e == "bfd" and json.loads(d)["kind"] == "CHANGED" for e, d in evs)
    try:
        st, evs = sse_until(admin, f"{R}/bfd/watch", changed, timeout=20, on_open=flip)
        kinds = [json.loads(d) for e, d in evs if e == "bfd"] if st == 200 else []
        ch = next((k for k in kinds if k["kind"] == "CHANGED"), None)
        check(kinds[:1] and kinds[0]["kind"] == "INITIAL" and ch and ch["previous_state"] == "UP" and ch["session"]["state"] == "DOWN" and ch["at"],
              "WatchBfd sends each session, then a change as it happens", kinds[-2:] or evs)
    finally:
        admin.post(f"{R}/show", {"command": "mock bfd up 192.168.10.2"})


def log_watch_checks(admin, R, router_id):
    """TelemetryService.WatchLogging (Prisma 0.149.25, #49) relayed as Server-Sent Events."""
    st, evs = sse(admin, f"{R}/logging/watch?subscriber=100.64.7.7&event=alloc&seconds=3")
    check(st == 200 and evs and evs[-1][0] == "end", "a 3 s watch streams and ends by itself", evs[-3:] if isinstance(evs, list) else evs)
    logs = [json.loads(d) for e, d in evs if e == "log"]
    check([l["kind"] for l in logs[:2]] == ["STARTED", "BOOT"], "STARTED comes first, then BOOT", logs[:2])
    allocs = [l for l in logs if l["kind"] == "ALLOC"]
    check(allocs and all(l["subscriber"] == "100.64.7.7" and l["port_last"] > l["port_first"] for l in allocs)
          and not any(l["kind"] == "RELEASE" for l in logs), "only the subscriber's allocations, with their port range", allocs[:2])
    check(all(l["at"] for l in allocs), "each event carries its time", allocs[:1])
    st, evs = sse(admin, f"{R}/logging/watch?subscriber=2001:db8:1200:ab12::1&event=alloc&seconds=2")
    subs = {json.loads(d)["subscriber"] for e, d in evs if e == "log" and json.loads(d)["kind"] == "ALLOC"} if st == 200 else set()
    check(subs == {"2001:db8:1200:ab00::/56"}, "a NAT64 subscriber is watched by any address and shown as its delegated prefix (#59)", subs or evs)
    st, b = sse(admin, f"{R}/logging/watch?pool=no-such-pool&seconds=3")
    check(st >= 400 and "Unknown pool" in errmsg(b), "a filter the box refuses is answered in its words", b)
    st, b = sse(admin, f"{R}/logging/watch?port=40000")
    check(st == 422, "a port without its public address is refused before the box", b)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.log_watch&limit=10")
    check(any(e["success"] and e["details"].get("subscriber") == "100.64.7.7" and e["details"].get("seconds") == 3 for e in audit["items"])
          and any(not e["success"] for e in audit["items"]), "each watch is in the audit log with its filters, refused ones too", audit["items"][:2])


def system_checks(admin, R, router_id):
    """SystemService (Prisma 0.149.25, #50) on the mock that lets prisma-web run it."""
    status = lambda: next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    name = next(r["name"] for r in admin.get("/routers")[1] if r["id"] == router_id)
    st, last = admin.get(f"{R}/system/upgrade")
    check(st == 200 and last["phase"] in ("PHASE_UNSPECIFIED", "API_RESTART", "FAILED"),
          "GetUpgradeStatus answers; a box with no run (the box's NOT_FOUND) reads as no run", last)
    st, b = admin.post(f"{R}/system/reboot", {"confirm": "not-the-name"})
    check(st == 422 and name in errmsg(b), "a reboot asks for the router's name, typed", b)
    st, b = admin.post(f"{R}/system/reboot", {"confirm": name})
    d = (b or {}).get("error", {}).get("diagnostics") or {}
    check(st >= 400 and d.get("reason") == "unsaved", "after the e2e commits the box refuses a reboot as unsaved (REASON_UNSAVED)", b)
    st, b = admin.post(f"{R}/system/reboot", {"confirm": name, "force": True})
    check(st == 200 and b["output"], "with force the reboot goes", b)
    s = status()
    check((s.get("maintenance") or {}).get("what") == "reboot" and s["maintenance"]["until"] is None,
          "the fleet shows the box in maintenance until it answers again", s.get("maintenance"))
    # The monitor leaves it alone meanwhile: no call every 5 s, probes 15 s or more apart (#52).
    # A poll already under way when the reboot was sent may still land (it times out in 4 s).
    time.sleep(5)
    t1 = status()["checked_at"]
    time.sleep(8)
    check(status()["checked_at"] == t1, "a box in maintenance is not polled every 5 s", (t1, status()["checked_at"]))
    st, b = admin.post(f"{R}/system/restart-dataplane", {"confirm": name})
    check(st == 200 and "restarted" in b["output"], "the dataplane restart answers when it has finished", b)
    check((status().get("maintenance") or {}).get("what") == "dataplane", "a restart that ran puts the box in maintenance (#57)", status().get("maintenance"))
    st, b = admin.post(f"{R}/show", {"command": "mock restart-dataplane apply-failed"})
    st, b = admin.post(f"{R}/system/restart-dataplane", {"confirm": name})
    d = (b or {}).get("error", {}).get("diagnostics") or {}
    check(st == 409 and d.get("reason") == "apply_failed" and (status().get("maintenance") or {}).get("what") == "dataplane",
          "an apply_failed restart is maintenance too: the box confirms by answering again (#57)", (b, status().get("maintenance")))
    st, evs = sse(admin, f"{R}/system/upgrade", {"version": ""})
    prog = [json.loads(d) for e, d in evs if e == "progress"] if st == 200 else []
    check(len(prog) == 1 and prog[0]["phase"] == "CHECKED" and prog[0]["newest"], "an upgrade with no version only checks: the newest release", evs)
    newest = prog[0]["newest"] if prog else ""
    st, b = sse(admin, f"{R}/system/upgrade", {"version": newest})
    check(st == 422, "an upgrade asks for the router's name too", b)
    st, evs = sse(admin, f"{R}/system/upgrade", {"version": newest, "confirm": name})
    phases = [json.loads(d)["phase"] for e, d in evs if e == "progress"] if st == 200 else []
    check(phases[:1] == ["STARTED"] and phases[-1:] == ["API_RESTART"] and "INSTALL" in phases and evs[-1][0] == "end",
          "the upgrade streams its phases up to API_RESTART, then ends", phases)
    # 0.153.3 (#97): the download streams its progress, and a line per connection resumed.
    downloads = [json.loads(d) for e, d in evs if e == "progress" and json.loads(d)["phase"] == "DOWNLOAD"] if st == 200 else []
    progress = [(x["downloaded_bytes"], x["total_bytes"]) for x in downloads if x.get("total_bytes")]
    check(len(progress) >= 2 and progress[-1][0] == progress[-1][1] and progress == sorted(progress)
          and any(x["message"].startswith("resuming at") and not x.get("total_bytes") for x in downloads)
          and phases.index("VERIFY") > max(i for i, ph in enumerate(phases) if ph == "DOWNLOAD"),
          "the download sends several DOWNLOADs with its progress and a line for a resume, all before VERIFY", downloads)
    m = status().get("maintenance") or {}
    check(m.get("what") == "upgrade" and m.get("until"), "after API_RESTART the box is in maintenance until api_away_seconds pass", m)
    st, last = admin.get(f"{R}/system/upgrade")
    check(st == 200 and last["phase"] == "API_RESTART" and last["version"] == newest, "GetUpgradeStatus reads the run back", last)
    wait_for(lambda: (lambda s: (not s.get("maintenance"), s))(status()), "and is out of maintenance once they have", timeout=20)
    st, evs = sse(admin, f"{R}/system/upgrade", {"version": "0.0.1", "confirm": name})
    failed = [json.loads(d) for e, d in evs if e == "progress" and json.loads(d)["phase"] == "FAILED"] if st == 200 else []
    check(failed and failed[0]["output"], "a failed upgrade carries the run's output", evs)
    check(not status().get("maintenance"), "and leaves no maintenance behind", status().get("maintenance"))
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.system.&limit=20")
    acts = {e["action"] for e in audit["items"]}
    check({"router.system.reboot", "router.system.restart-dataplane", "router.system.upgrade", "router.system.upgrade-check"} <= acts
          and any(not e["success"] for e in audit["items"]), "every attempt is in the audit log, refused ones too", sorted(acts))
    # 0.149.26 (#51): WhoAmI says the account may run them; a restart that loses the connection
    # (management on the dataplane, as on 192.0.2.198) leaves the box in maintenance.
    check((status().get("access") or {}).get("can_operate") is True, "WhoAmI says prisma-web's account may operate the box (can_operate)", status().get("access"))
    st, b = admin.post(f"{R}/show", {"command": "mock restart-dataplane drops"})
    check(st == 200, "mock: the next dataplane restart drops the connection", b)
    st, b = admin.post(f"{R}/system/restart-dataplane", {"confirm": name})
    check(st == 502, "a restart that loses the connection is not a refusal", b)
    m = status().get("maintenance") or {}
    check(m.get("what") == "dataplane" and m.get("until") is None, "and the box shows in maintenance until it answers again", m)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.system.restart-dataplane&limit=1")
    check(audit["items"] and audit["items"][0]["details"].get("connection_lost") is True, "the audit log says the connection was lost", audit["items"][:1])


def content_traffic_checks(admin, args, R, router_id):
    """Traffic by content (Prisma 0.161.0's prefix sets, #141): off until an administrator turns it
    on for a router; on, the catalog is pushed into the box as prefix sets and what each content took
    is counted; off, they are cleared."""
    sfx = uuid.uuid4().hex[:6]
    made, made_user = None, None
    try:
        st, b = admin.get(f"{R}/content-traffic?window=1h")
        check(st == 200 and b["enabled"] is False and b["rows"] == [], "counting by content is off until an administrator turns it on", b)
        st, b = admin.get(f"{R}/content-traffic?window=2h")
        check(st == 422, "a window is 1h, 24h or 7d", b)
        # A content of its own, so the catalog has prefixes even with no Internet.
        st, c = admin.post("/contents", {"name": f"e2e traffic {sfx}", "color": "#22aa55"})
        made = c["id"]
        admin.put(f"/contents/{made}/manual", {"prefixes": ["198.51.100.0/24", "2001:db8:77::/48"]})

        uname, pw = f"e2e-ct-{sfx}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": uname, "password": pw, "role": "operator"})
        made_user = u["id"]
        op = Client(args.base)
        op.post("/auth/login", {"username": uname, "password": pw})
        st, b = op.put(f"{R}/content-traffic", {"enabled": True})
        check(st == 403, "an operator cannot turn counting by content on", b)

        st, b = admin.put(f"{R}/content-traffic", {"enabled": True})
        sets = (b or {}).get("counting") or {}
        check(st == 200 and b["enabled"] and sets.get("sets", 0) >= 1 and sets.get("prefixes", 0) >= 2 and not b["warning"],
              f"turned on, the catalog is pushed into the router as prefix sets ({sets.get('sets')} contents, {sets.get('prefixes')} prefixes)", b)
        time.sleep(3)
        admin.put(f"{R}/content-traffic", {"enabled": True})
        st, b = admin.get(f"{R}/content-traffic?window=1h")
        mine = next((r for r in b["rows"] if r["content_id"] == made), None)
        other = next((r for r in b["rows"] if r["content_id"] is None), None)
        check(st == 200 and mine and mine["bytes_in"] > 0 and mine["name"] == f"e2e traffic {sfx}" and other and other["bytes_in"] > 0,
              "what each content took is counted, and what no content holds is other", b["rows"][:3])
        st, f = admin.get("/content-traffic?window=1h")
        check(st == 200 and f["routers"] >= 1 and any(r["content_id"] == made for r in f["rows"]), "the fleet sums the routers counting", f)

        # A refused push is not tried again every minute: it holds the account's process on the box (#145).
        admin.put(f"{R}/content-traffic", {"enabled": False})
        admin.post(f"{R}/show", {"command": "mock prefix-sets refuse"})
        st, b = admin.put(f"{R}/content-traffic", {"enabled": True})
        c1 = (b or {}).get("counting") or {}
        check(st == 200 and "refused" in (b.get("warning") or "") and c1.get("failures") == 1 and c1.get("retry_at"),
              "a refused push says why, and when it is tried again", b)
        st, b = admin.put(f"{R}/content-traffic", {"enabled": True})
        c2 = (b or {}).get("counting") or {}
        check(c2.get("failures") == 1 and c2.get("retry_at") == c1.get("retry_at"), "until then it is not pushed again", c2)
        admin.post(f"{R}/show", {"command": "mock prefix-sets accept"})
        st, au = admin.get(f"/audit?action=router.content_counting&limit=10&router_id={router_id}")
        check(any(e["action"] == "router.content_counting.on" for e in au.get("items", [])), "turning it on is in the change log", au)
        st, b = admin.put(f"{R}/content-traffic", {"enabled": False})
        st2, g = admin.get(f"{R}/content-traffic?window=1h")
        check(st == 200 and not b["enabled"] and not b["warning"] and g["enabled"] is False, "turned off, the router's sets are cleared", b)
    finally:
        admin.post(f"{R}/show", {"command": "mock prefix-sets accept"})
        admin.put(f"{R}/content-traffic", {"enabled": False})
        if made:
            admin.delete(f"/contents/{made}")
        if made_user:
            admin.delete(f"/users/{made_user}")


def capture_checks(admin, args, R, router_id):
    """The capture of one subscriber (Prisma 0.161.0, #140): an administrator's, one at a time, for
    an inside address, a public address and port, or a PPPoE login; it ends by itself, its table
    per port says which ports were reached from outside, its pcap is raw IP; each step is in the
    change log, and a box before 0.161.0 answers 501."""
    sfx = uuid.uuid4().hex[:6]
    made_user, old = None, None
    try:
        name, pw = f"e2e-cap-{sfx}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": name, "password": pw, "role": "operator"})
        made_user = u["id"]
        op = Client(args.base)
        op.post("/auth/login", {"username": name, "password": pw})
        st, b = op.post(f"{R}/captures", {"target": "100.64.0.10"})
        check(st == 403, "an operator cannot capture a subscriber: it is an administrator's", b)

        for bad, why in (("100.64.0.0/24", "a prefix"), ("2001:db8::1", "IPv6"), ("", "nothing")):
            st, b = admin.post(f"{R}/captures", {"target": bad})
            check(st == 422, f"a capture of {why} is refused before the box", b)
        st, b = admin.post(f"{R}/captures", {"target": "100.64.0.10", "seconds": 121})
        check(st == 422 and "120" in errmsg(b), "more than 120 seconds is refused in the box's words", b)

        st, b = admin.post(f"{R}/captures", {"target": "100.64.0.10", "seconds": 3, "packets": 1000})
        check(st == 201 and b["capture"]["state"] == "running" and b["address"] == "100.64.0.10" and b["via"] == "address",
              "an administrator starts a capture of an inside address", b)
        cid = b["capture"]["id"]
        st, b = admin.post(f"{R}/captures", {"target": "100.64.0.11"})
        check(st == 409 and "one at a time" in errmsg(b), "a second capture is refused while one runs", b)

        def ended():
            st, c = admin.get(f"{R}/captures/{cid}")
            return (st == 200 and c["state"] != "running", c)
        c = wait_for(ended, "the capture ends by itself at its seconds", timeout=15)
        check(c["state"] == "ended" and "seconds" in c["why"] and c["packets"] > 50 and c["snaplen"] == 96,
              f"it took {c['packets']} packets of 96 bytes and says why it ended", c)
        st, a = admin.get(f"{R}/captures/{cid}/analysis")
        reading = {f"{p['proto']}/{p['port']}": p["reading"] for p in a.get("ports", [])}
        check(st == 200 and reading.get("6/52344") == "both-ways" and reading.get("17/3074") == "inbound-first"
              and reading.get("17/5060") == "receive-only", "its table per port says which ports outside reached first, or only", reading)
        raw = admin.call_raw("GET", f"{R}/captures/{cid}/pcap")
        st, ctype, body = raw
        check(st == 200 and ctype.startswith("application/vnd.tcpdump.pcap") and body[:4] == bytes.fromhex("d4c3b2a1")
              and int.from_bytes(body[20:24], "little") == 101, "its pcap is raw IP, as a file", (st, ctype, body[:24].hex()))

        st, b = admin.post(f"{R}/captures", {"target": "203.0.113.70:8443", "seconds": 30, "proto": 17})
        check(st == 201 and b["via"] == "translation" and b["address"].startswith("100.64.") and b["from"] == "203.0.113.70:8443",
              "a public address and port lead to the subscriber who holds them", b)
        cid2 = b["capture"]["id"]
        st, b = admin.post(f"{R}/captures/{cid2}/stop")
        check(st == 200 and b["state"] == "stopped" and "stopped by" in b["why"], "a capture is stopped by hand", b)

        st, s = admin.get(f"{R}/pppoe/sessions")
        alice = next((x for x in s.get("sessions", []) if x["user"] == "alice" and x.get("address")), None)
        if alice:
            st, b = admin.post(f"{R}/captures", {"target": "ALICE", "seconds": 1})
            check(st == 201 and b["via"] == "pppoe" and b["address"] == alice["address"], "a PPPoE login leads to its session's address", b)
            wait_for(lambda: (admin.get(f"{R}/captures/{b['capture']['id']}")[1]["state"] != "running", None), "the login's capture ends", timeout=10)
        st, b = admin.post(f"{R}/captures", {"target": "nobody-here"})
        check(st == 422 and "no PPPoE session" in errmsg(b), "a login with no session says so", b)

        st, lst = admin.get(f"{R}/captures")
        check(st == 200 and lst[0]["started"] >= lst[-1]["started"] and any(x["id"] == cid for x in lst), "the router's captures, newest first", lst)
        st, _ = admin.delete(f"{R}/captures/{cid}")
        st2, _ = admin.get(f"{R}/captures/{cid}")
        check(st == 204 and st2 == 404, "a capture is deleted", st2)
        st, au = admin.get(f"/audit?action=router.capture.&limit=30&router_id={router_id}")
        acts = {e["action"] for e in au.get("items", [])}
        check({"router.capture.start", "router.capture.stop", "router.capture.fetch", "router.capture.delete"} <= acts,
              "every start, stop, fetch and delete is in the change log", sorted(acts))

        st, r = admin.post("/routers", {"name": f"e2e-cap-old-{sfx}", "api_url": args.lines_mock})
        old = r.get("id")
        st, b = admin.post(f"/routers/{old}/captures", {"target": "100.64.0.10"})
        check(st == 501, "a box before 0.161.0 has no capture: 501", b)
    finally:
        if made_user:
            admin.delete(f"/users/{made_user}")
        if old:
            admin.delete(f"/routers/{old}")


def bng_checks(admin, R, router_id):
    """The BNG's PPPoE sessions (Prisma 0.155.7, #98): the reads, the trail an operator searches and the
    change log records, and the session clears."""
    st, b = admin.get(f"{R}/pppoe/sessions")
    users = [(x["user"], x["state"]) for x in b.get("sessions", [])] if st == 200 else []
    check(st == 200 and b["running"] and ("alice", "active") in users and ("", "starting") in users and b["text"],
          "the sessions list who is dialled in, one still authenticating, with the box's screen", b)
    alice = next((x for x in b.get("sessions", []) if x["user"] == "alice"), {})
    check(alice.get("ipv6_delegated_prefix") == "2001:db8:200::/56" and alice.get("rate_limit_down_kbit") == 300000,
          "a session carries its IPv6 prefixes and its plan in kbit/s", alice)
    st, d = admin.get(f"{R}/pppoe/sessions/{alice.get('session_id', '').upper()}")
    check(st == 200 and [q["direction"] for q in d["shapers"]] == ["down"] and [p["direction"] for p in d["policers"]] == ["up"],
          "a session's detail: the download shaped, the upload policed (the default since 0.155.15)", d)
    st, b = admin.get(f"{R}/pppoe/sessions/0a1b")
    check(st == 422, "a session id that is not 16 hexadecimal digits is refused before the router", b)
    st, b = admin.get(f"{R}/pppoe/sessions/ffffffffffffffff")
    check(st == 404 and "no PPPoE session" in errmsg(b), "an unknown session is the router's NOT_FOUND, in its words", b)
    st, s = admin.get(f"{R}/pppoe/summary")
    check(st == 200 and s["control_plane"] == "running" and s["sessions_active"] == 2 and s["rate_limit_download"] == "shaper"
          and [(x["address"], x["state"]) for x in s["radius_servers"]] == [("192.0.2.10", "active"), ("192.0.2.11", "failed")],
          "the summary: the control plane, the sessions by state, how plans are enforced, each RADIUS server's state", s)
    st, h = admin.get(f"{R}/pppoe/history?address=100.64.0.10")
    held = [(x["user"], x["held"], x.get("cause", "")) for x in h.get("sessions", [])] if st == 200 else []
    check(held == [("dave", False, "User-Request"), ("alice", True, "")] and all(x["start"] for x in h["sessions"]),
          "the trail says who held an inside address, oldest first: dave until he hung up, alice since", h)
    st, h = admin.get(f"{R}/pppoe/history?address=100.64.0.10&at=50h")
    check(st == 200 and [x["user"] for x in h["sessions"]] == ["dave"], "at an instant, only who held it then", h)
    st, h = admin.get(f"{R}/pppoe/history?address=2001:db8:200:0:1::1")
    check(st == 200 and [x["user"] for x in h["sessions"]] == ["alice"] and h["sessions"][0]["delegated"],
          "an IPv6 address names the session its delegated prefix was given to (0.155.12)", h)
    st, b = admin.get(f"{R}/pppoe/history?at=1h&since=2d")
    check(st == 422, "an instant and a period together are refused before the router", b)
    st, b = admin.get(f"{R}/pppoe/history?since=yesterday")
    check(st == 422 and "not a time" in errmsg(b), "a time the router cannot read is refused in its words", b)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.pppoe-history&limit=10")
    check(any(e["details"].get("address") == "100.64.0.10" for e in audit.get("items", [])), "each trail search is in the change log, with its filters", audit)
    st, v = admin.get(f"{R}/pppoe/verify")
    check(st == 200 and v["verdict"] == "INTACT" and v["head_seq"] == 1042 and len(v["head_sha256"]) == 64,
          "the trail's hash chain is intact, its head to compare with a copy off the box", v)
    st, b = admin.post(f"{R}/clear", {"target": "pppoe_session", "name": alice.get("session_id", "")})
    check(st == 200 and b["command"] == f"clear pppoe session {alice.get('session_id')}", "an operator ends a PPPoE session", b)
    st, b = admin.post(f"{R}/clear", {"target": "pppoe_user", "name": "nobody"})
    check(st == 409 and "no PPPoE session" in errmsg(b), "ending a user with no session is the router's refusal", b)
    st, b = admin.post(f"{R}/clear", {"target": "pppoe_session", "name": "alice"})
    check(st == 422, "a session clear needs a session id", b)
    st, b = admin.get(f"{R}/events?kind=radius&last=0")
    check(st == 200 and any(e["subject"] == "192.0.2.11" and e.get("component") == "bng" for e in b["events"]),
          "a RADIUS server's failure is in the box's record, from the BNG (0.155.5)", b)


WG_PEER = "cGVlciBrZXksIHRoaXJ0eS10d28gYnl0ZXMgb2YgayE="
KEY_WORD = re.compile(r"[A-Za-z0-9+/]{43}=")


def tunnel_checks(admin, R):
    """Tunnels (Prisma 0.156.10 and 0.156.11, #101): ListTunnels, the area `tunnels`, a tunnel
    written as lines at its block, a WireGuard key generated on the box and never read, the
    commit check's refusals, `tcp-mss` as an interface field, and CGNAT's `rebalance`."""
    st, live = admin.get(f"{R}/tunnels")
    by = {t["name"]: t for t in (live or {}).get("tunnels", [])}
    gre, wg = by.get("tun0") or {}, by.get("tun1") or {}
    check(st == 200 and gre.get("mode") == "gre" and gre.get("encrypted") is False and gre.get("overhead_bytes") == 24 and gre.get("mtu") == 1476
          and gre.get("tcp_mss") == 1436 and gre.get("state") == "up", "ListTunnels: a GRE tunnel, not encrypted, its overhead and MSS clamp", gre)
    check(wg.get("encrypted") is True and wg.get("peer_state") == "established" and wg.get("peer_endpoint") == "198.51.100.20:51820"
          and wg.get("handshake_age_seconds") == 37 and KEY_WORD.fullmatch(wg.get("public_key", "")) and wg.get("listen_port") == 51820,
          "ListTunnels: a WireGuard tunnel's peer, handshake and public key", wg)
    check(gre.get("cgnat_translates") is True, "a box with a CGNAT pool says a subscriber's traffic into a tunnel is translated", gre)
    st, t = admin.get(f"{R}/config/typed?areas=tunnels,interfaces")
    tc = {x["name"]: x for x in (t or {}).get("tunnels", [])}
    ifs = {x["name"]: x for x in (t or {}).get("interfaces", [])}
    check(st == 200 and tc.get("tun1", {}).get("private_key_set") is True and tc["tun1"].get("public_key") == wg.get("public_key")
          and ifs.get("tun0", {}).get("kind") == "tunnel" and ifs["tun0"].get("tcp_mss") == 1436,
          "the area tunnels reads a key only as set, its public key as the dataplane's; a tunnel is an interface of kind tunnel", (tc, ifs.get("tun0")))
    st, running = admin.get(f"{R}/config/running")
    keys = [l.strip() for l in running["text"].splitlines() if KEY_WORD.search(l)]
    check("tunnel wireguard private-key <set, not shown>" in running["text"] and all(l.startswith("tunnel wireguard peer-public-key ") for l in keys),
          "no private key in the running configuration: only the peer's public one", keys)
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun5"], "lines": [
            "tunnel mode wireguard", "tunnel source 203.0.113.10", "tunnel wireguard listen-port 51825", "tunnel wireguard private-key generate",
            f"tunnel wireguard peer-public-key {WG_PEER}", "ipv4 address 172.16.5.1/31"]})
        check(st == 200, "a WireGuard tunnel is written as lines at its block, its key generated on the box", b)
        st, shown = admin.get(C)
        check(st == 200 and "interface tun5" in shown["text"] and " tunnel wireguard private-key <set, not shown>" in shown["text"]
              and not [l for l in shown["text"].splitlines() if KEY_WORD.search(l) and "peer-public-key" not in l],
              "the generated key is in the candidate, never in what the browser reads", shown.get("text"))
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun5"], "lines": ["tunnel wireguard private-key notakey"]})
        check(st == 422 and "notakey" not in json.dumps(b), "a refusal never echoes the key it refuses", b)
        st, b = admin.post(f"{R}/config/typed/{cid}/set", {"interface": {"name": "tun5", "tcp_mss": 1400}, "fields": ["tcp_mss"]})
        check(st == 200 and b["lines"] == ["tcp-mss 1400"], "tcp-mss is an interface field (0.156.10)", b)
        st, ct = admin.get(f"{R}/config/typed?areas=tunnels&candidate={cid}")
        t5 = next((x for x in ct.get("tunnels", []) if x["name"] == "tun5"), {})
        check(t5.get("private_key_set") and KEY_WORD.fullmatch(t5.get("public_key", "")) and t5.get("listen_port") == 51825,
              "the candidate's new tunnel reads its key as set and its public key", t5)
        st, chk = admin.post(f"{C}/check")
        check(st == 200 and chk.get("passed"), "a complete WireGuard tunnel passes the check", chk)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun1"], "lines": ["no tunnel wireguard private-key <set, not shown>"]})
        st2, ct = admin.get(f"{R}/config/typed?areas=tunnels&candidate={cid}")
        t1 = next((x for x in ct.get("tunnels", []) if x["name"] == "tun1"), {})
        check(st == 200 and t1.get("private_key_set") is False, "a key removed as read: the back end gives it its key, of that tunnel only", (b, t1))
        st, chk = admin.post(f"{C}/check")
        check(st == 200 and not chk.get("passed") and "error: interface tun1: a WireGuard tunnel needs tunnel wireguard private-key" in json.dumps(chk),
              "the commit check refuses a WireGuard tunnel without a private key, in the box's words", chk)
        st, b = admin.post(f"{R}/config/typed/{cid}/delete", {"area": "interfaces", "name": "tun0"})
        st2, shown = admin.get(C)
        check(st == 200 and b["lines"] == ["no interface tun0"] and "interface tun0" not in shown["text"], "a tunnel is removed whole", b)
        st, b = admin.post(f"{C}/edit", {"path": ["nat", "cgnat"], "lines": ["rebalance enable"]})
        st2, shown = admin.get(C)
        check(st == 200 and "  rebalance enable" in shown["text"], "rebalance enable is a line of nat > cgnat (0.156.8)", b)
    finally:
        admin.delete(C)
    st, live = admin.get(f"{R}/tunnels")
    check([x["name"] for x in live["tunnels"]] == ["tun0", "tun1", "tun2"], "nothing committed: the dataplane has the same tunnels", live)


SEEDED_PSK = "Zk3x9pQ2-vB7sT4mN8wR1yC6dF0hJ5aL"


def wan_checks(admin, R):
    """A branch's WAN (Prisma 0.156.14, #104): a lease on wan1, DHCP written as fields and refused as
    the box's commit check refuses it, a tunnel that follows an interface, BGP listen ranges with
    the sessions they accept (0.156.13), and 0.156.10-0.156.14's PPPoE session interfaces never
    shown as configuration (#634)."""
    st, ifs = admin.get(f"{R}/interfaces")
    wan1 = next((i for i in (ifs or {}).get("interfaces", []) if i["name"] == "wan1"), {})
    lease = wan1.get("dhcp") or {}
    check(st == 200 and lease.get("state") == "bound" and lease.get("address") in wan1.get("addresses", []) and lease.get("distance") == 200
          and lease.get("preferred") is True and lease.get("router"), "ListInterfaces: wan1's lease, its address among the interface's", wan1)
    check(not any(i.get("dhcp") for i in ifs["interfaces"] if i["name"] != "wan1"), "an interface without a DHCP client has no lease", [i["name"] for i in ifs["interfaces"] if i.get("dhcp")])
    st, t = admin.get(f"{R}/config/typed?areas=interfaces")
    tw = next((i for i in (t or {}).get("interfaces", []) if i["name"] == "wan1"), {})
    check(st == 200 and tw.get("ipv4_dhcp") is True and tw.get("dhcp_distance") == 200 and not tw.get("ipv4"), "GetConfig: ipv4_dhcp and dhcp_distance, the leased address not configuration", tw)
    st, running = admin.get(f"{R}/config/running")
    check(st == 200 and " ipv4 address dhcp" in running["text"] and "pppoe_session" not in running["text"]
          and not any(i["name"].startswith("pppoe_session") for i in t["interfaces"]),
          "a PPPoE session's interface (0.156.10-0.156.14, #634) is not shown as configuration, text or typed", [l for l in running["text"].splitlines() if "pppoe_session" in l])

    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    T = f"{R}/config/typed/{cid}"
    try:
        st, d = admin.get(f"{C}/compare")
        check(st == 200 and "pppoe_session" not in d["diff"], "nor in a compare", d.get("diff"))
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "ipv4": [], "ipv4_dhcp": True, "dhcp_distance": 180}, "fields": ["ipv4", "ipv4_dhcp", "dhcp_distance"]})
        st2, chk = admin.post(f"{C}/check")
        st3, d = admin.get(f"{C}/compare")
        check(st == 200 and chk.get("passed") and "+  ipv4 address dhcp" in d["diff"] and "+  dhcp default-route distance 180" in d["diff"],
              "SetConfig: a typed address replaced by a lease, its route's distance with it", (b, chk, d.get("diff")))
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "ipv4": ["10.8.0.1/24"]}, "fields": ["ipv4"]})
        st2, chk = admin.post(f"{C}/check")
        check(not chk.get("passed") and "an IPv4 address is leased or typed, not both" in json.dumps(chk), "DHCP beside a typed address is refused", chk)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "ipv4_dhcp": False, "dhcp_distance": 180}, "fields": ["ipv4_dhcp"]})
        st2, chk = admin.post(f"{C}/check")
        check(not chk.get("passed") and "dhcp default-route distance without ipv4 address dhcp" in json.dumps(chk), "a distance without DHCP is refused", chk)
        st, b = admin.post(f"{C}/edit", {"path": ["interface lo"], "lines": ["ipv4 address dhcp"]})
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["ipv4 address pppoe"]})
        st2, chk = admin.post(f"{C}/check")
        text = json.dumps(chk)
        check(not chk.get("passed") and "not on a loopback or a tunnel" in text and "ipv4 address pppoe beside ipv4 address 192.168.10.1/24" in text,
              "DHCP on the loopback, and a PPPoE client beside a typed address (0.157.5, #109), are refused", chk)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun9"], "lines": ["tunnel mode gre", "tunnel source wan9", "tunnel destination 198.51.100.79"]})
        st2, chk = admin.post(f"{C}/check")
        check(st == 200 and "tunnel source wan9: no interface wan9" in json.dumps(chk), "a source following an interface that does not exist is refused", (b, chk))
    finally:
        admin.delete(C)

    chk, st, b = commit_lines(admin, R, [(["interface tun7"], ["tunnel mode gre", "tunnel source wan1", "tunnel destination 198.51.100.77", "ipv4 address 172.16.7.1/30"])], "e2e: a tunnel following wan1", acknowledge_diverge=True)
    check(chk.get("passed") and st == 200, "a GRE tunnel whose source follows wan1 commits", (chk, b))
    try:
        st, live = admin.get(f"{R}/tunnels")
        t7 = next((t for t in (live or {}).get("tunnels", []) if t["name"] == "tun7"), {})
        check(t7.get("source_interface") == "wan1" and t7.get("source") == lease.get("address", "").split("/")[0] and t7.get("state") == "up",
              "ListTunnels: the source follows wan1, resolved to its lease's address", t7)
        st, t = admin.get(f"{R}/config/typed?areas=tunnels")
        tc = next((x for x in (t or {}).get("tunnels", []) if x["name"] == "tun7"), {})
        check(tc.get("source_interface") == "wan1", "GetConfig: TunnelConfig.source_interface", tc)
        st, ifs = admin.get(f"{R}/interfaces")
        wan1 = next((i for i in ifs["interfaces"] if i["name"] == "wan1"), {})
        check("tun7" in (wan1.get("dhcp") or {}).get("followed_by", []), "the lease says which tunnels follow it", wan1.get("dhcp"))
    finally:
        chk, st, b = commit_lines(admin, R, [([], ["no interface tun7"])], "e2e: tun7 removed", acknowledge_diverge=True)
        check(st == 200, "tun7 removed", b)

    bgp = ["router bgp 65000"]
    chk, st, b = commit_lines(admin, R, [(bgp, ["neighbor BRANCHES peer-group", "neighbor BRANCHES remote-as external", "bgp listen range 10.255.0.0/16 peer-group BRANCHES",
                                                 "bgp listen limit 50"])], "e2e: a hub's listen range", acknowledge_diverge=True)
    check(chk.get("passed") and st == 200, "a listen range into a complete peer-group commits", (chk, b))
    try:
        st, n = admin.get(f"{R}/bgp")
        dyn = [x for x in (n or {}).get("neighbors", []) if x.get("dynamic")]
        check(st == 200 and [x["peer"] for x in dyn] == ["10.255.0.2", "10.255.0.6"] and all(x["state"] == "Established" for x in dyn)
              and not any(x["peer"] == "BRANCHES" for x in n["neighbors"]), "ListBgpNeighbors: the sessions the range accepted, marked dynamic", n)
        st, t = admin.get(f"{R}/config/typed?areas=bgp")
        b0 = next((x for x in (t or {}).get("bgp", []) if not x["vrf"]), {})
        check(b0.get("listen_ranges") == [{"prefix": "10.255.0.0/16", "peer_group": "BRANCHES"}] and b0.get("listen_limit") == 50
              and not any(l.startswith("bgp listen") for l in b0.get("other", [])), "GetConfig: listen_ranges and listen_limit, not other", b0)
        st, c = admin.post(f"{R}/config/candidates")
        C = f"{R}/config/candidates/{c['candidate_id']}"
        T = f"{R}/config/typed/{c['candidate_id']}"
        try:
            st, b = admin.post(f"{C}/edit", {"path": bgp, "lines": ["no neighbor BRANCHES"]})
            check(st == 422 and "named by bgp listen range 10.255.0.0/16" in json.dumps(b), "a peer-group a range names is not removed as a line", b)
            st, b = admin.post(f"{T}/delete", {"area": "bgp", "name": "BRANCHES", "asn": "65000"})
            check(st == 422 and "named by bgp listen range" in json.dumps(b), "nor through DeleteConfig", b)
            st, b = admin.post(f"{C}/edit", {"path": bgp, "lines": ["bgp listen range 10.255.1.1/24 peer-group BRANCHES", "bgp listen range 10.254.0.0/16 peer-group NOBODY"]})
            st2, chk = admin.post(f"{C}/check")
            text = json.dumps(chk)
            check(st == 200 and not chk.get("passed") and "has host bits" in text and "overlaps bgp listen range 10.255.0.0/16" in text and "peer-group NOBODY is not declared" in text,
                  "a range with host bits, one that overlaps and one into a group not declared are refused", chk)
        finally:
            admin.delete(C)
    finally:
        chk, st, b = commit_lines(admin, R, [(bgp, ["no bgp listen range 10.255.0.0/16 peer-group BRANCHES", "no bgp listen limit", "no neighbor BRANCHES"])], "e2e: the listen range removed", acknowledge_diverge=True)
        check(st == 200, "the listen range and its group removed", (chk, b))


def quality_checks(admin, R):
    """A tunnel's path quality (Prisma 0.156.16, #105): the seeded paths as the prober measures them -
    tun0 good by STAMP, tun1 by ICMP with no one-way figure, tun2 demoted over the congested WAN -
    the statements as fields, the VTY's and the commit check's refusals, and a second demoted path
    ranked behind the least bad."""
    st, live = admin.get(f"{R}/tunnels")
    by = {t["name"]: t for t in (live or {}).get("tunnels", [])}
    t0, t1, t2 = by.get("tun0", {}), by.get("tun1", {}), by.get("tun2", {})
    check(st == 200 and t0.get("quality_probe") == "stamp" and t0.get("quality_state") == "good" and t0.get("quality_destination") == "172.16.255.2"
          and 0 < t0.get("quality_latency_ms", -1) < 60 and t0.get("quality_out_jitter_ms", -1) >= 0 and t0.get("quality_probes") == 50 and not t0.get("quality_local_preference"),
          "ListTunnels: a good path by STAMP, to its /30's far end, with each direction's figures", t0)
    check(t1.get("quality_probe") == "icmp" and t1.get("quality_state") == "good" and t1.get("quality_out_loss_percent") == -1 and t1.get("quality_back_jitter_ms") == -1,
          "a path by ICMP has no one-way figure; with no threshold it is never demoted", t1)
    check(t2.get("quality_state") == "demoted" and re.fullmatch(r"latency 9\d\.\d ms over 60 ms", t2.get("quality_reason", "")) and t2.get("quality_local_preference") == 99
          and t2.get("quality_prepend") == 1, "a path past its threshold is demoted: why, and what it did to its routes", t2)
    st, t = admin.get(f"{R}/config/typed?areas=tunnels")
    tc = {x["name"]: x for x in (t or {}).get("tunnels", [])}
    q0 = tc.get("tun0", {})
    check((q0.get("quality_probe"), q0.get("quality_loss"), q0.get("quality_latency"), q0.get("quality_jitter"), q0.get("quality_hold"), q0.get("quality_hysteresis")) == ("stamp", 5, 60, 30, 5, -1),
          "GetConfig: TunnelConfig.quality_*, -1 for a timer not said", q0)
    st, running = admin.get(f"{R}/config/running")
    check(" quality probe stamp" in running.get("text", "") and " quality threshold loss 5 latency 60 jitter 30" in running["text"], "the statements in the running configuration", None)

    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun1"], "lines": ["quality threshold loss 101"]})
        check(st == 422 and "expected 1-100 (percent)" in json.dumps(b), "a threshold out of range is refused by the VTY", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["quality probe icmp"]})
        check(st == 422 and "only a tun<n> tunnel takes quality statements" in json.dumps(b), "only a tunnel takes quality statements", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun0"], "lines": ["no quality probe"]})
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun9"], "lines": ["tunnel mode gre", "tunnel source 203.0.113.10", "tunnel destination 198.51.100.79", "ipv4 address 172.16.9.1/24", "quality probe stamp"]})
        st2, chk = admin.post(f"{C}/check")
        text = json.dumps(chk)
        check(st == 200 and not chk.get("passed") and "interface tun0: quality without a probe" in text and "interface tun9: no address to probe" in text,
              "quality without a probe, and a probe on a /24 with no destination, are refused", chk)
    finally:
        admin.delete(C)

    chk, st, b = commit_lines(admin, R, [(["interface tun1"], ["quality threshold latency 10"])], "e2e: tun1 held to 10 ms", acknowledge_diverge=True)
    check(chk.get("passed") and st == 200, "a threshold commits", (chk, b))
    try:
        st, live = admin.get(f"{R}/tunnels")
        by = {t["name"]: t for t in (live or {}).get("tunnels", [])}
        t1, t2 = by.get("tun1", {}), by.get("tun2", {})
        check(t1.get("quality_state") == "demoted" and (t1.get("quality_local_preference"), t1.get("quality_prepend"), t2.get("quality_local_preference"), t2.get("quality_prepend")) == (99, 1, 98, 2),
              "two demoted paths: the least bad first (local-preference 99, one prepend), the worse behind it", (t1, t2))
    finally:
        chk, st, b = commit_lines(admin, R, [(["interface tun1"], ["no quality threshold"])], "e2e: tun1's threshold removed", acknowledge_diverge=True)
        check(st == 200, "tun1's threshold removed", b)


def sdwan_checks(admin, args, router_id):
    """The SD-WAN map (#108): the hub (prisma-mock) and its branch (prisma-mock-sdwan) joined end to end -
    GRE by the overlay /30, measured; WireGuard, encrypted - the hub's IPsec tunnel to a far end no router
    answers for, demoted; the BGP session over the GRE; the hub's steering rules on the paths they use
    (#110); and only the routers a user may see."""
    st, b = admin.post("/routers", {"name": f"e2e-branch-{uuid.uuid4().hex[:6]}", "api_url": "http://prisma-mock-sdwan:50051"})
    check(st == 201, "the simulated branch is registered", b)
    branch = b["id"]
    made_user = None
    try:
        def joined():
            st, g = admin.get("/sdwan/topology")
            if st != 200:
                return False, g
            nodes = {n["id"]: n for n in g["nodes"]}
            mine = [e for e in g["edges"] if e["b"] and branch in (e["a"]["node"], e["b"]["node"])]
            return len(mine) == 2 and all(nodes[e["a"]["node"]]["hostname"] == "prisma-hq" or nodes[e["b"]["node"]]["hostname"] == "prisma-hq" for e in mine), g
        g = wait_for(joined, "GET /sdwan/topology: the branch's two tunnels are joined to the hub's")
        nodes = {n["id"]: n for n in g["nodes"]}
        mine = {(e["a"] if e["a"]["node"] == branch else e["b"])["tunnel"]["name"]: e for e in g["edges"] if e["b"] and branch in (e["a"]["node"], e["b"]["node"])}
        gre, wg = mine.get("tun0", {}), mine.get("tun1", {})
        side = lambda e, mine_: e["a"] if (e["a"]["node"] == branch) == mine_ else e["b"]
        check(gre.get("joined_by") == "overlay" and gre.get("status") == "good" and side(gre, True)["tunnel"]["mode"] == "gre"
              and not side(gre, True)["tunnel"]["encrypted"], "GRE: joined by the overlay /30, measured good, in clear", gre.get("id"))
        check([(x["peer"], x["state"]) for x in side(gre, True)["bgp"]] == [("172.16.255.1", "Established")], "the branch's BGP session to the hub runs over the GRE", side(gre, True)["bgp"])
        check(wg.get("joined_by") == "overlay" and side(wg, True)["tunnel"]["encrypted"] and side(wg, False)["tunnel"]["mode"] == "wireguard",
              "WireGuard: joined, encrypted at both ends", wg.get("id"))
        check(nodes[branch]["role"] == "branch" and nodes[router_id]["role"] == "hub", "the hub and the branch are told apart", (nodes[branch], nodes[router_id]))
        ext = [e for e in g["edges"] if e["a"]["node"] == router_id and e["a"]["tunnel"]["name"] == "tun2"]
        check(len(ext) == 1 and ext[0]["external"] == "ext:198.51.100.30" and ext[0]["status"] == "demoted" and not ext[0]["b"]
              and any(n["id"] == "ext:198.51.100.30" and n["kind"] == "external" for n in g["nodes"]),
              "a tunnel to a far end no router answers for goes to an external node, demoted", ext)
        rules = lambda e, mine_=False: [(r["name"], r["state"]) for r in (side(e, mine_) or {}).get("steering", [])]
        check(rules(wg) == [("BRANCH-NET", "steering")] and rules(wg, True) == [] and rules(gre) == [],
              "the hub's rule over its WireGuard is on the hub's end of that path only (#110)", (rules(wg), rules(wg, True), rules(gre)))
        voice = ext[0]["a"]["steering"] if ext else []
        check([(r["name"], r["dscp"], r["state"]) for r in voice] == [("VOICE", "ef", "fallen back")] and voice[0]["reason"].startswith("tun2 demoted: "),
              "the rule over the demoted tun2 is on its path, fallen back with the box's reason", voice)

        name, pw = f"e2e-sdwan-{uuid.uuid4().hex[:6]}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": name, "password": pw, "role": "viewer"})
        made_user = u["id"]
        st, b = admin.put(f"/users/{made_user}/access/{branch}", {"role": "none"})
        check(st == 204, "the branch is hidden from a viewer", b)
        v = Client(args.base)
        v.post("/auth/login", {"username": name, "password": pw})
        st, gv = v.get("/sdwan/topology")
        check(st == 200 and branch not in {n["id"] for n in gv["nodes"]} and not any(branch in (e["a"]["node"], (e["b"] or {}).get("node")) for e in gv["edges"]),
              "a router hidden from a user is not on their map, nor its tunnels", [n["name"] for n in gv["nodes"]])
    finally:
        if made_user:
            admin.delete(f"/users/{made_user}")
        admin.delete(f"/routers/{branch}")


def openssl_pems():
    """A CA and a certificate it signed, with the certificate's key: made here, thrown away."""
    with tempfile.TemporaryDirectory() as d:
        run = lambda *a: subprocess.run(["openssl", *a], cwd=d, check=True, capture_output=True)
        run("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "30", "-subj", "/CN=e2e CA")
        run("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "hub.key", "-out", "hub.csr", "-subj", "/CN=hub.e2e.example")
        run("x509", "-req", "-in", "hub.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "hub.pem", "-days", "30")
        read = lambda f: open(os.path.join(d, f)).read()
        return read("ca.pem"), read("hub.pem"), read("hub.key")


def ipsec_checks(admin, R, router_id):
    """IPsec (Prisma 0.156.12, #102): an IPsec tunnel's IKE and CHILD SAs, its preshared key never
    read and never shown, the commit check's refusals, and the certificate store: read by every
    account, changed by an operator, recorded without the PEM."""
    st, live = admin.get(f"{R}/tunnels")
    t2 = next((t for t in (live or {}).get("tunnels", []) if t["name"] == "tun2"), {})
    sa = (t2.get("child_sas") or [{}])[0]
    check(st == 200 and t2.get("mode") == "ipsec" and t2.get("encrypted") is True and t2.get("ike_state") == "ESTABLISHED"
          and t2.get("ike_peer") == "198.51.100.30:500" and sa.get("state") == "INSTALLED" and sa.get("bytes_in", 0) > 0
          and "AUTHENTICATION_FAILED" in t2.get("last_failure", ""), "ListTunnels: an IPsec tunnel's IKE SA, CHILD SA and last failure", t2)
    st, t = admin.get(f"{R}/config/typed?areas=tunnels")
    tc = next((x for x in (t or {}).get("tunnels", []) if x["name"] == "tun2"), {})
    check(st == 200 and tc.get("ike_preshared_key_set") is True and tc.get("ike_remote_id") == "branch2.example" and tc.get("dpd") == -1
          and SEEDED_PSK not in json.dumps(t), "the area tunnels reads the preshared key only as set", tc)
    st, running = admin.get(f"{R}/config/running")
    check(st == 200 and "tunnel ipsec preshared-key <set, not shown>" in running["text"] and SEEDED_PSK not in running["text"],
          "the running configuration's preshared key is masked", [l for l in running["text"].splitlines() if "ipsec" in l])
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    psk = "e2e-preshared-" + uuid.uuid4().hex[:12]
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun6"], "lines": [
            "tunnel mode ipsec", "tunnel source 203.0.113.10", f"tunnel ipsec preshared-key {psk}", "tunnel ipsec remote-id branch6.example",
            "tunnel ipsec ike-proposal aes256gcm16-prfsha384-ecp384", "ipv4 address 172.16.6.1/30"]})
        check(st == 200 and psk not in json.dumps(b), "a hub's IPsec tunnel (no destination) is written as lines; the answer never has the key", b)
        st, d = admin.get(f"{C}/compare")
        check(st == 200 and "+  tunnel ipsec preshared-key <set, not shown>" in d["diff"] and psk not in d["diff"], "the diff masks the key", d.get("diff"))
        st, chk = admin.post(f"{C}/check")
        check(st == 200 and chk.get("passed"), "a hub's tunnel with a key passes the check", chk)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun6"], "lines": ["tunnel ipsec preshared-key short-key"]})
        check(st == 422 and "short-key" not in json.dumps(b) and "16 to 128" in json.dumps(b), "a short key is refused in the box's words, never echoed", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun6"], "lines": ["no tunnel ipsec preshared-key <set, not shown>", "tunnel ipsec certificate branch", "tunnel ipsec ike-proposal 3des-sha1-modp1024"]})
        st2, chk = admin.post(f"{C}/check")
        check(st == 200 and not chk.get("passed") and "3des is refused in an ike-proposal" in json.dumps(chk),
              "the key removed as read; a weak proposal is refused first, saying which, as the box orders it", (b, chk))
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun6"], "lines": ["no tunnel ipsec ike-proposal 3des-sha1-modp1024"]})
        st2, chk = admin.post(f"{C}/check")
        check(not chk.get("passed") and "a certificate and no tunnel ipsec ca" in json.dumps(chk), "a certificate without a CA is refused", chk)
        st, b = admin.post(f"{C}/edit", {"path": ["interface tun6"], "lines": ["tunnel ipsec ca lab-ca"]})
        st2, chk = admin.post(f"{C}/check")
        check(not chk.get("passed") and "a certificate this box does not hold: branch" in json.dumps(chk), "a certificate the store does not hold is refused", chk)
    finally:
        admin.delete(C)

    st, pki = admin.get(f"{R}/ipsec/pki")
    names = {p["name"]: p for p in (pki or {}).get("items", [])}
    check(st == 200 and names.get("hub", {}).get("key_held") is True and names.get("lab-ca", {}).get("kind") == "ca", "ListIpsecPki: the store, never a key", pki)
    try:
        ca, cert, key = openssl_pems()
    except (OSError, subprocess.CalledProcessError) as e:
        print(f"  (skip) the store's import: no openssl here ({e})")
        return
    name = "e2e-" + uuid.uuid4().hex[:6]
    st, b = admin.post(f"{R}/ipsec/pki", {"kind": "certificate", "name": name, "pem": cert})
    check(st == 422 and "PRIVATE KEY" in errmsg(b), "a certificate without its key is refused in the box's words", b)
    st, b = admin.post(f"{R}/ipsec/pki", {"kind": "certificate", "name": name, "pem": cert + key})
    item = (b or {}).get("item") or {}
    key_body = [l for l in key.splitlines() if l and not l.startswith("-----")]
    check(st == 200 and item.get("subject") == "CN=hub.e2e.example" and item.get("issuer") == "CN=e2e CA" and item.get("key_held") is True
          and len(item.get("sha256_fingerprint", "").split(":")) == 32 and not any(l in json.dumps(b) for l in key_body),
          "a certificate and its key are imported: the answer says what it is, nothing of the key", b)
    st, b = admin.post(f"{R}/ipsec/pki", {"kind": "ca", "name": name + "-ca", "pem": ca})
    check(st == 200 and b["item"]["kind"] == "ca", "a CA is imported", b)
    st, b = admin.post(f"{R}/ipsec/pki", {"kind": "ca", "name": "x", "pem": "x" * 40000})
    check(st == 422, "a PEM longer than 32 KiB is refused before the box", b)
    st, aud = admin.get(f"/audit?router_id={router_id}&action=router.ipsec_pki.&limit=10")
    check(st == 200 and any(e["details"].get("name") == name and e["details"].get("sha256") == item.get("sha256_fingerprint") for e in aud["items"])
          and any(not e["success"] for e in aud["items"]) and not any(l in json.dumps(aud) for l in key_body),
          "each import is in the audit log with its fingerprint, refused ones too, never the PEM", aud["items"][:2])
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        admin.post(f"{C}/edit", {"path": ["interface tun7"], "lines": ["tunnel mode ipsec", "tunnel source 203.0.113.12", f"tunnel ipsec certificate {name}", f"tunnel ipsec ca {name}-ca"]})
        st, chk = admin.post(f"{C}/check")
        check(st == 200 and chk.get("passed"), "a tunnel naming the imported certificate and CA passes the check", chk)
    finally:
        admin.delete(C)
    st, b = admin.delete(f"{R}/ipsec/pki/{name}")
    st2, b2 = admin.delete(f"{R}/ipsec/pki/{name}-ca")
    st3, b3 = admin.delete(f"{R}/ipsec/pki/{name}")
    check(st == 200 and st2 == 200 and st3 == 404, "an entry is deleted; one not there is 404", (b, b2, b3))


SEEDED_SECRETS = ["lab-secret", "radius-one", "radius-two", "coa-secret"]


def secret_text_checks(admin, R):
    """The configuration's text carries the box's secrets (GetRunning, ShowCandidate: Prisma's
    clients.md says not to show it raw); the back end masks them everywhere it hands text to the
    browser, and gives a masked line sent back its secret again from the candidate (#100)."""
    st, running = admin.get(f"{R}/config/running")
    check(st == 200 and "local-user lab password <set, not shown>" in running["text"]
          and "server 192.0.2.10 secret <set, not shown>" in running["text"]
          and not any(x in running["text"] for x in SEEDED_SECRETS), "the running configuration's secrets are masked", running.get("text"))
    st, tree = admin.get(f"{R}/config/tree")
    check(st == 200 and not any(x in json.dumps(tree) for x in SEEDED_SECRETS)
          and any(l["text"] == "local-user lab password <set, not shown>" for i in tree["instances"] for l in i["lines"]),
          "the tree's secrets are masked, and a masked line is still matched", [i for i in tree["instances"] if i.get("path") == ["pppoe"]])
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    try:
        check(st == 200 and not any(x in c.get("text", "") for x in SEEDED_SECRETS), "the candidate's text is masked as opened")
        st, b = admin.post(f"{C}/edit", {"path": ["pppoe"], "lines": ["no local-user ghost password <set, not shown>"]})
        check(st == 422 and "not shown cannot be sent back" in errmsg(b), "a masked line the candidate does not have is refused", b)
        st, b = admin.post(f"{C}/edit", {"path": ["pppoe"], "lines": ["no local-user lab password <set, not shown>"]})
        st2, shown = admin.get(C)
        check(st == 200 and st2 == 200 and "local-user lab" not in shown["text"] and not any(x in shown["text"] for x in SEEDED_SECRETS),
              "a masked line sent back removes what it names: the back end gives it its secret again", (b, shown.get("text")))
        st, d = admin.get(f"{C}/compare")
        check(st == 200 and "local-user lab password <set, not shown>" in d["diff"] and "lab-secret" not in d["diff"], "the diff is masked", d)
    finally:
        admin.delete(C)


BNG_SECRETS = ["e2e-user-pw", "e2e-radius-secret", "e2e-coa-secret"]


def bng_config_checks(admin, R):
    """The BNG's configuration as fields (Prisma 0.155.7, #99): the pppoe and aaa blocks read with
    their secrets never read, set by the fields named, a secret written but never echoed, and the
    refusals of the commit check said at SetConfig (0.156.5)."""
    st, t = admin.get(f"{R}/config/typed?areas=pppoe,aaa")
    p, a = t.get("pppoe") or {}, (t.get("aaa") or {}).get("radius") or {}
    check(st == 200 and p.get("configured") and p["interfaces"] == ["lan0"] and p["gateway"] == "100.64.0.1"
          and p["ipv6_delegated_pools"] == [{"prefix": "2001:db8:200::/40", "length": 56}], "the pppoe block reads as fields", p)
    check(p.get("local_users") == [{"name": "lab", "password_set": True, "password": ""}]
          and [(x["address"], x["priority"], x["secret_set"], x["secret"]) for x in a.get("servers", [])] == [("192.0.2.10", 1, True, ""), ("192.0.2.11", 2, True, "")]
          and a.get("retries") is None and a.get("dynamic_authorization_port") == 3799,
          "the aaa block reads as fields: a secret is only set or not, an absent timer is null", a)
    check(not any(x in json.dumps(t) for x in ["lab-secret", "radius-one", "coa-secret"]), "no secret is ever read")
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    T = f"{R}/config/typed/{cid}"
    try:
        st, b = admin.post(f"{T}/set", {"pppoe": {"gateway": "100.64.0.1"}, "fields": []})
        check(st == 422 and "empty mask" in errmsg(b), "the pppoe block is never set whole by an empty mask", b)
        st, b = admin.post(f"{T}/set", {"pppoe": {"session_limit": 20000, "rate_limit_download": "policer",
                                                   "local_users": [{"name": "lab"}, {"name": "e2e", "password": BNG_SECRETS[0]}]},
                                        "fields": ["session_limit", "rate_limit_download", "local_users"]})
        check(st == 200 and b["path"] == ["pppoe"] and "session-limit 20000" in b["lines"] and "rate-limit download policer" in b["lines"]
              and "local-user e2e password <set, not shown>" in b["lines"] and BNG_SECRETS[0] not in json.dumps(b),
              "SetConfig writes the fields named, the new user's password staged but never echoed", b)
        st, b = admin.post(f"{T}/set", {"pppoe": {"local_users": [{"name": "nopw"}]}, "fields": ["local_users"]})
        check(st == 422 and "needs a password" in errmsg(b), "a new local user without a password is refused in the box's words", b)
        st, b = admin.post(f"{T}/set", {"aaa": {"radius": {"retries": 0, "servers": [
            {"address": "192.0.2.10", "auth_port": 1645}, {"address": "192.0.2.11"}, {"address": "192.0.2.12", "secret": BNG_SECRETS[1], "role": "acct"}]}},
            "fields": ["radius.retries", "radius.servers"]})
        check(st == 200 and b["path"] == ["aaa", "radius"] and "retries 0" in b["lines"]
              and "server 192.0.2.10 secret <set, not shown> auth-port 1645 priority 1" in b["lines"]
              and "server 192.0.2.12 secret <set, not shown> role acct priority 3" in b["lines"] and BNG_SECRETS[1] not in json.dumps(b),
              "RADIUS: retries 0 is a value, a server's secret is kept when left empty, a new one takes the next priority", b)
        st, b = admin.post(f"{T}/set", {"aaa": {"radius": {"servers": [{"address": "192.0.2.13"}]}}, "fields": ["radius.servers"]})
        check(st == 422 and "needs a secret" in errmsg(b), "a new RADIUS server without a secret is refused", b)
        st, b = admin.post(f"{T}/set", {"aaa": {"radius": {"dynamic_authorization_clients": [{"address": "192.0.2.20"}, {"address": "192.0.2.21", "secret": BNG_SECRETS[2]}]}},
                                        "fields": ["radius.dynamic_authorization_clients"]})
        check(st == 200 and b["lines"] == ["dynamic-authorization client 192.0.2.21 secret <set, not shown>"], "a Disconnect/CoA client is added, its secret not echoed", b)
        # The commit check's refusals at SetConfig (0.156.5): nothing is staged.
        st, b = admin.post(f"{T}/set", {"pppoe": {"gateway": ""}, "fields": ["gateway"]})
        check(st == 409 and "pppoe: not applied: no gateway" in errmsg(b), "a pppoe block without a gateway is refused at SetConfig, in the box's words (0.156.5)", b)
        st, b = admin.post(f"{T}/set", {"pppoe": {"address_pools": ["100.64.0.0/22", "10.99.0.0/24"]}, "fields": ["address_pools"]})
        check(st == 409 and "10.99.0.0/24 not covered" in errmsg(b), "an address pool no CGNAT pool covers is refused, the range named (#622)", b)
        st, b = admin.post(f"{T}/set", {"aaa": {"radius": {"dynamic_authorization_listen": "192.0.2.99"}}, "fields": ["radius.dynamic_authorization"]})
        check(st == 409 and "not on this box" in errmsg(b), "a Disconnect/CoA listener on an address the box does not hold is refused (#622)", b)
        st, b = admin.post(f"{T}/delete", {"area": "pppoe", "name": "lan0"})
        check(st == 422, "removing pppoe removes the whole block: a name is refused before the box", b)
        st, ct = admin.get(f"{R}/config/typed?areas=pppoe,aaa&candidate={cid}")
        cp, ca = ct["pppoe"], ct["aaa"]["radius"]
        check(cp["gateway"] == "100.64.0.1" and cp["address_pools"] == ["100.64.0.0/22"] and cp["session_limit"] == 20000
              and [u["name"] for u in cp["local_users"]] == ["lab", "e2e"] and ca["retries"] == 0 and len(ca["servers"]) == 3,
              "the candidate holds what was staged, and nothing of what was refused", ct)
        st, cmp = admin.get(f"{R}/config/candidates/{cid}/compare")
        check(st == 200 and "local-user e2e password <set, not shown>" in cmp["diff"] and not any(x in cmp["diff"] for x in BNG_SECRETS),
              "the candidate's diff shows the new user, its password masked", cmp)
        st, b = admin.post(f"{R}/config/candidates/{cid}/commit", {"comment": "e2e: BNG configuration", "confirmed_minutes": 0})
        check(st == 200, "the BNG's configuration commits", b)
        st, t = admin.get(f"{R}/config/typed?areas=pppoe,aaa")
        check(t["pppoe"]["rate_limit_download"] == "policer" and [x["address"] for x in t["aaa"]["radius"]["servers"]] == ["192.0.2.10", "192.0.2.11", "192.0.2.12"],
              "the running configuration reads back as committed", t)
        st, running = admin.get(f"{R}/config/running")
        st2, aud = admin.get("/audit?action=config.commit&limit=5")
        check(not any(x in running["text"] + json.dumps(aud) for x in BNG_SECRETS), "no secret in the running configuration nor in the commit's log")
    finally:
        admin.delete(f"{R}/config/candidates/{cid}")
    # Back as it was, through the API, for the UI tests that read it after.
    st, c = admin.post(f"{R}/config/candidates")
    T = f"{R}/config/typed/{c['candidate_id']}"
    admin.post(f"{T}/set", {"pppoe": {"session_limit": 16000, "rate_limit_download": "", "local_users": [{"name": "lab"}]},
                            "fields": ["session_limit", "rate_limit_download", "local_users"]})
    admin.post(f"{T}/set", {"aaa": {"radius": {"servers": [{"address": "192.0.2.10", "auth_port": 1812}, {"address": "192.0.2.11"}],
                                               "dynamic_authorization_clients": [{"address": "192.0.2.20"}]}},
                            "fields": ["radius.retries", "radius.servers", "radius.dynamic_authorization_clients"]})
    st, b = admin.post(f"{R}/config/candidates/{c['candidate_id']}/commit", {"comment": "e2e: undo BNG configuration", "confirmed_minutes": 0})
    st, t = admin.get(f"{R}/config/typed?areas=pppoe,aaa")
    check(t["pppoe"]["session_limit"] == 16000 and len(t["aaa"]["radius"]["servers"]) == 2 and t["aaa"]["radius"]["retries"] is None,
          "the BNG's configuration back as it was", t)


def cgnat_screen_checks(admin, R, router_id):
    """The rest of show cgnat, typed (Prisma 0.150.3, #63)."""
    for name, key in [("top", "subscribers"), ("blocks", "pools"), ("drops", "nodes"), ("memory", "heap_bytes"), ("algs", "pools"),
                      ("forwards", "forwards"), ("identity", "loaded"), ("ha", "fingerprint"), ("history", "verdict")]:
        st, b = admin.get(f"{R}/cgnat/{name}")
        check(st == 200 and key in b and b.get("text"), f"the {name} screen answers its fields and the router's screen", b)
    # The blocks left to hand out, per worker (#114, as Prisma 0.158.5 #661): less in use and lent.
    st, b = admin.get(f"{R}/cgnat/blocks")
    w3 = next((w for w in b["pools"][0]["workers"] if w["thread"] == 3), {})
    check(w3.get("free") == 2048 - 1900 - 64 and b["pools"][0].get("free") == sum(w["free"] for w in b["pools"][0]["workers"]),
          "the blocks screen counts each worker's free blocks, less those lent", b["pools"][0])
    check(b.get("tightest") == {"pool": "RFC6598", "thread": 3, "free": 84, "blocks": 2048, "low": True},
          "the blocks screen names the worker that runs out first, under 10% of its slice", b.get("tightest"))
    # The subscribers using the most ports (#128): as many as asked, the most ports first.
    st, b = admin.get(f"{R}/cgnat/top?count=25")
    used = [s["ports_used"] for s in (b or {}).get("subscribers", [])]
    check(st == 200 and len(used) == 25 and used == sorted(used, reverse=True) and b.get("holding_blocks", 0) >= len(used),
          "the top port users: 25 asked, the most ports first, among every subscriber holding blocks", used[:5])
    # Ports per protocol (Prisma 0.162.13, #172): TCP and UDP each have every port of a block, and
    # ports_used is the fuller protocol's, not their sum.
    subs = (b or {}).get("subscribers", [])
    check(subs and all(s["ports_used"] == max(s["ports_tcp"], s["ports_udp"]) and s["ports_tcp"] <= s["ports_total"]
                       and s["ports_udp"] <= s["ports_total"] for s in subs)
          and any(s["ports_udp"] > s["ports_tcp"] for s in subs) and "TCP" in b.get("text", ""),
          "0.162.13: each top port user says TCP and UDP apart, ports in use being the fuller one", subs[:3])
    # show cgnat ha peer <file> (Prisma 0.152.11, #95).
    st, b = admin.get(f"{R}/cgnat/ha")
    check(st == 200 and b["peer_read"] is False and b.get("peer_path", "") == "", "the HA screen reads the default peer copy without a path", b)
    st, b = admin.get(f"{R}/cgnat/ha?peer_path=/var/lib/prisma-routing/ha-peer.conf")
    check(st == 200 and b["peer_read"] and b["agree"] and b["peer_path"] == "/var/lib/prisma-routing/ha-peer.conf" and "agree" in b["text"],
          "a peer copy at another path is read and compared", b)
    st, b = admin.get(f"{R}/cgnat/ha?peer_path=/dev/zero")
    check(st == 200 and not b["peer_read"] and b["peer_unread"] == "/dev/zero is not a regular file" and not b["agree"],
          "a path that cannot be read answers why, not an error", b)
    st, b = admin.get(f"{R}/cgnat/ha?peer_path=ha-peer.conf")
    check(st == 422, "a relative path is refused before the router", b)
    # One VRRP id, two routers: one per family (Prisma 0.153.1, #96).
    st, b = admin.get(f"{R}/cgnat/ha")
    vrs = sorted((x["interface"], x["vr_id"], x.get("family", 0), x.get("virtual_mac", "")) for x in b.get("routers", []))
    check(vrs == [("lan0", 10, 4, "00:00:5e:00:01:0a"), ("lan0", 10, 6, "00:00:5e:00:02:0a")],
          "the HA screen carries vrid 10 twice, told apart by family, each with its own virtual MAC", vrs)
    st, b = admin.get(f"{R}/vrrp")
    v6 = next((x for x in b.get("routers", []) if x.get("family") == 6), {})
    check(v6.get("addresses", [""])[0].startswith("fe80:"), "an IPv6 virtual router leads with its link-local", b)
    st, b = admin.get(f"{R}/cgnat/history")
    check(b.get("verdict") == "INTACT", "the history verdict reads by name", b)
    st, b = admin.get(f"{R}/cgnat/translation?address=203.0.113.70&port=8443")
    check(st == 200 and b["subscriber"].startswith("100.64.") and b["source"] == "BPA", "a public address and port lead to their subscriber", b)
    st, b = admin.get(f"{R}/cgnat/translation?address=192.0.2.1&port=80")
    check(st == 404 and "outside address" in errmsg(b), "an address no pool owns is NOT_FOUND, in the box's words", b)
    st, b = admin.get(f"{R}/cgnat/translation?address=nope&port=80")
    check(st == 422, "a bad address is refused before the box", b)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.translation&limit=5")
    check(any(e["success"] and e["details"].get("port") == 8443 for e in audit["items"]), "each lookup is in the audit log", audit["items"][:2])


def sfp_checks(admin, R):
    """Third-party SFP+ modules, opt-in (Prisma 0.151.2, #69): read, and staged as lines."""
    st, s = admin.get(f"{R}/system")
    check(st == 200 and s.get("unsupported_sfp_configured") is False and s.get("unsupported_sfp_booted_known") is True and s.get("hardware_text"),
          "GetSystem says whether third-party SFP+ modules are allowed, configured and as booted", s)
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["system", "hardware"], "lines": ["unsupported-sfp allow"]})
        check(st == 200, "unsupported-sfp allow is taken under system > hardware", b)
        st, cmp = admin.get(f"{C}/compare")
        check("unsupported-sfp allow" in cmp["diff"], "and reaches the diff", cmp)
        # The rings of the dataplane card (Prisma 0.161.12, #154): a figure the card takes is staged,
        # one it does not is refused with what it takes, and the box's screen lists them.
        st, b = admin.post(f"{C}/edit", {"path": ["system", "hardware"], "lines": ["rx-ring 2048", "tx-ring 4096"]})
        check(st == 200, "rx-ring and tx-ring the card takes are taken under system > hardware", b)
        st, b = admin.post(f"{C}/edit", {"path": ["system", "hardware"], "lines": ["rx-ring 100"]})
        check(st >= 400 and "64 to 8192 in steps of 8" in errmsg(b), "a ring the card does not take is refused with what it takes", b)
        st, cmp = admin.get(f"{C}/compare")
        check("rx-ring 2048" in cmp["diff"] and "tx-ring 4096" in cmp["diff"], "and the rings reach the diff", cmp)
        st, g = admin.get(f"{R}/config/grammar")
        hw = next((m for m in g["modes"] if m["key"] == "system > hardware"), {})
        check(any(x["syntax"].startswith("rx-ring") for grp in hw.get("groups", []) for x in grp["statements"]), "the grammar offers the rings", hw)
        check("rx-ring" in s["hardware_text"] and "steps of 8" in s["hardware_text"], "show system hardware lists the card's rings and what it takes", s["hardware_text"])
    finally:
        admin.delete(C)


def next_hop_checks(admin, R):
    """A static route to blackhole, Null0, reject or an interface matches its statement (#92)."""
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        routes = ["198.51.100.0/24 next-hop blackhole description pool", "198.51.100.64/26 next-hop Null0", "198.51.100.128/26 next-hop reject", "198.51.100.192/26 next-hop wan0"]
        st, b = admin.post(f"{C}/edit", {"path": ["router static"], "lines": routes})
        check(st == 200, "static routes to blackhole, Null0, reject and an interface are taken", b)
        st, t = admin.get(f"{R}/config/tree?candidate={c['candidate_id']}")
        lines = {l["text"]: l for i in t["instances"] for l in i["lines"]}
        check(all(lines.get(r, {}).get("statement") for r in routes), "and each matches the next-hop statement", [lines.get(r) for r in routes])
    finally:
        admin.delete(C)


def pending_configuration_checks(admin, R, router_id):
    """A configuration partially applied at boot (Prisma 0.151.5, #70): the health, the screen, save refused, given up."""
    status = lambda: next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    wait_for(lambda: (lambda s: (s.get("configuration") == "serving", s))(status()), "fleet status carries prisma.v1.Configuration's health (SERVING)")
    st, b = admin.get(f"{R}/screens/pending-configuration")
    check(st == 200 and not b.get("pending") and not b.get("left_out"), "with the whole configuration applied nothing is pending", b)
    st, b = admin.post(f"{R}/show", {"command": "mock pending on"})
    check(st == 200, "mock: a card missing at boot left part of the configuration out", b)
    try:
        wait_for(lambda: (lambda s: (s.get("configuration") == "not-serving", s))(status()), "a pending configuration shows in the fleet status", timeout=20)
        st, b = admin.get(f"{R}/screens/pending-configuration")
        check(st == 200 and b["pending"] and b["cards"] == ["wan9"] and "interface wan9" in b["left_out"] and b["since"] and b["path"],
              "GetPendingConfiguration names the missing card, the statements left out and since when", b)
        st, b = admin.post(f"{R}/config/save")
        check(st == 409 and "pending" in errmsg(b), "save is refused while part of the configuration is pending, in the box's words", b)
        st, b = admin.post(f"{R}/clear", {"target": "configuration_pending"})
        check(st == 200 and "clear configuration pending" in json.dumps(b), "clear configuration pending gives the statements up", b)
    finally:
        admin.post(f"{R}/show", {"command": "mock pending off"})
    wait_for(lambda: (lambda s: (s.get("configuration") == "serving", s))(status()), "SERVING again once they are given up", timeout=20)
    st, b = admin.get(f"{R}/screens/pending-configuration")
    check(st == 200 and not b.get("pending"), "and nothing is pending", b)


def screen_checks(admin, R, router_id):
    """The rest of the screens and the probes (Prisma 0.150.6, #64)."""
    for name, key in [("ospf-interfaces", "interfaces"), ("isis-interfaces", "circuits"), ("hardware", "nics"), ("routing-logging", "daemons")]:
        st, b = admin.get(f"{R}/screens/{name}")
        check(st == 200 and b.get(key) and b.get("text"), f"the {name} screen answers its fields and the router's screen", b)
    st, b = admin.get(f"{R}/screens/ospf-interfaces")
    check(any(i["mtu_stall"] for i in b["interfaces"]), "an OSPF interface whose MTU differs from the dataplane's is marked", b["interfaces"])
    # A card forwarding without DPDK (Prisma 0.163.0, #177): the dataplane's and Linux's at once, on
    # a driver DPDK cannot use, and the box's warning in the screen.
    st, b = admin.get(f"{R}/screens/hardware")
    slow = [n for n in b.get("nics", []) if n["name"] in b.get("dataplane_holds", []) and not n["dpdk_driver"]]
    check([n["name"] for n in slow] == ["eno1"] and "WARNING: eno1: NOT LOADED BY DPDK" in b.get("text", ""),
          "0.163.0: an onboard card is held through Linux's driver, and show hardware warns", {"slow": slow, "holds": b.get("dataplane_holds")})
    for kind, name in [("mib", "PRISMA-MIB.txt"), ("zabbix", "prisma-zabbix-7.0.yaml")]:
        req = urllib.request.Request(admin.base + "/api" + f"{R}/snmp-file?kind={kind}")
        with admin.opener.open(req, timeout=20) as r:
            body = r.read().decode()
            check(r.status == 200 and name in r.headers.get("Content-Disposition", "") and "67033" in body,
                  f"the {kind} file downloads under the box's name, with its enterprise number", r.headers.get("Content-Disposition"))
    st, evs = sse(admin, f"{R}/probe/ping", {"host": "192.0.2.1", "count": 3})
    probes = [json.loads(d) for e, d in evs if e == "probe"] if st == 200 else []
    replies = [p for p in probes if p.get("reply")]
    ends = [p for p in probes if p.get("end")]
    check(len(replies) == 3 and ends and ends[0]["end"]["received"] == 3 and evs[-1][0] == "end", "a ping streams each reply, then its summary", probes[-2:] or evs)
    for tool, part in [("traceroute", "hop"), ("mtr", "mtr_hop")]:
        st, evs = sse(admin, f"{R}/probe/{tool}", {"host": "192.0.2.1", "count": 1})
        check(st == 200 and any(json.loads(d).get(part) for e, d in evs if e == "probe"), f"{tool} streams its hops", evs[-3:] if isinstance(evs, list) else evs)
    st, b = sse(admin, f"{R}/probe/ping", {"host": "bad;host"})
    check(st >= 400 and "Unknown host" in errmsg(b), "a host the box refuses is answered in its words", b)
    st, audit = admin.get(f"/audit?router_id={router_id}&action=router.command&limit=10")
    check(any(e["details"].get("command") == "ping 192.0.2.1" for e in audit["items"]), "each probe is recorded as a console command", audit["items"][:2])


def log_export_checks(admin, router_id):
    """CGNAT log export (Prisma 0.149.15, #34) on prisma-mock-2, which has all three streams."""
    R = f"/routers/{router_id}"
    st, lg = admin.get(f"{R}/logging")
    kinds = [s["kind"] for s in (lg or {}).get("streams", [])]
    check(st == 200 and kinds == ["syslog", "ipfix-tcp", "ipfix-udp"] and all(s["configured"] and s["delivering"] for s in lg["streams"]),
          "GetLogging lists the three streams, configured and delivering", lg)
    status = lambda: next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    wait_for(lambda: (lambda s: (s.get("log_export") == "serving", s))(status()), "fleet status carries the log export's health (SERVING)")
    st, b = admin.post(f"{R}/show", {"command": "mock log-export stall"})
    check(st == 200, "mock: the syslog collector stops taking anything", b)
    try:
        s = wait_for(lambda: (lambda s: (s.get("log_export") == "not-serving", s))(status()), "a stalled log export shows in the fleet status", timeout=20)
        check(s["online"] and s.get("health") == "serving", "a stalled log export does not make the router offline or not serving", s)
        lg = wait_for(lambda: (lambda b: (any(e["kind"] == "log-stalled" for e in b.get("events", [])), b))(admin.get(f"{R}/logging")[1]),
                      "the log-stalled event reaches the router's log events", timeout=20)
        sy = lg["streams"][0]
        check(not sy["delivering"] and sy["stalled_reason"] and sy["connection"] == "disconnected", "the syslog stream reads stalled, with the reason", sy)
        st, audit = admin.get(f"/audit?router_id={router_id}&action=box.log&limit=5")
        check(st == 200 and not audit["items"], "log export events stay out of the change log", audit)
    finally:
        admin.post(f"{R}/show", {"command": "mock log-export deliver"})
    wait_for(lambda: (lambda s: (s.get("log_export") == "serving", s))(status()), "SERVING again once the collector takes the backlog", timeout=20)


def health_checks(admin, router_id):
    """grpc.health.v1 in the monitor (#29); the mock's stats-segment hook stands in for a stuck dataplane."""
    status = lambda: next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    wait_for(lambda: (lambda s: (s.get("health") == "serving", s))(status()), "fleet status carries the health check (SERVING)")
    st, b = admin.post(f"/routers/{router_id}/show", {"command": "mock stats-segment down"})
    check(st == 200, "mock: dataplane statistics taken down", b)
    try:
        s = wait_for(lambda: (lambda s: (s.get("health") == "not-serving", s))(status()), "NOT_SERVING is reported as not serving", timeout=20)
        check("NOT_SERVING" in (s.get("error") or ""), "a NOT_SERVING router says why, not just offline", s)
    finally:
        admin.post(f"/routers/{router_id}/show", {"command": "mock stats-segment up"})
    wait_for(lambda: (lambda s: (s.get("health") == "serving" and s["online"], s))(status()), "SERVING again once the statistics answer", timeout=20)


def content_checks(admin, args):
    """Whose content an address is (#130): the shipped catalog, an operator's content and its own
    prefixes, the precedence, the lookup and a table's classification; with the Internet, the
    published lists and the ASes' announcements."""
    sfx = uuid.uuid4().hex[:6]
    made, made_user = [], None
    try:
        st, cat = admin.get("/contents")
        keys = {c["key"] for c in (cat or {}).get("contents", [])}
        check(st == 200 and {"google", "netflix", "meta", "akamai", "cloudflare"} <= keys,
              "the catalog ships Google, Netflix, Meta, Akamai and Cloudflare", sorted(k for k in keys if k))
        akamai = next(c for c in cat["contents"] if c["key"] == "akamai")
        check(akamai["shared"] and 20940 in akamai["asns"], "Akamai is a shared CDN, with AS20940", akamai)

        st, a = admin.post("/contents", {"name": f"e2e cache {sfx}", "color": "#123456", "asns": [], "domains": ["*.Cache.Example.", "cache.example"]})
        check(st == 201 and a["key"] is None and a["domains"] == ["cache.example"], "an administrator adds a content; its domains are made canonical", a)
        made.append(a["id"])
        st, b = admin.post("/contents", {"name": f"E2E CACHE {sfx}"})
        check(st == 409, "a second content of the same name is refused", b)
        st, b = admin.post("/contents", {"name": f"e2e bad {sfx}", "asns": [64512]})
        check(st == 422, "a private AS is refused", b)

        st, b = admin.put(f"/contents/{a['id']}/manual", {"prefixes": ["198.51.100.77/24", "2001:db8:c0::/48", "198.51.100.0/24"]})
        check(st == 200 and b["prefixes"].get("manual") == 2, "own prefixes are set, their host bits cleared and the same one kept once", b)
        st, b = admin.put(f"/contents/{a['id']}/manual", {"prefixes": ["not-a-prefix"]})
        check(st == 422 and "not-a-prefix" in errmsg(b), "a word that is not a prefix is refused", b)

        st, inner = admin.post("/contents", {"name": f"e2e inner {sfx}", "color": "#654321", "shared": True})
        made.append(inner["id"])
        admin.put(f"/contents/{inner['id']}/manual", {"prefixes": ["198.51.100.0/25"]})
        st, lk = admin.get("/contents/lookup?address=198.51.100.7")
        check(st == 200 and lk["content"]["content_id"] == inner["id"] and lk["content"]["prefix"] == "198.51.100.0/25"
              and len(lk["matches"]) == 2 and lk["content"]["shared"],
              "an address is the content of the longest prefix of the same source; every match listed", lk)
        st, lk = admin.get("/contents/lookup?address=198.51.100.200")
        check(lk["content"]["content_id"] == a["id"] and lk["content"]["source"] == "manual", "outside the inner prefix, the outer content", lk)
        st, lk = admin.get("/contents/lookup?address=2001:db8:c0::1")
        check(lk["content"]["content_id"] == a["id"], "an IPv6 address is looked up too", lk)
        st, lk = admin.get("/contents/lookup?address=192.0.2.250")
        check(st == 200 and lk["content"] is None, "an address in no content says so", lk)
        st, lk = admin.get("/contents/lookup?address=nonsense")
        check(st == 422, "a lookup of a word is refused", lk)

        st, cl = admin.post("/contents/classify", {"addresses": ["198.51.100.9", "198.51.100.0/26", "198.51.100.128/25", "192.0.2.250", "eth0"]})
        got = {c["address"]: c["content_id"] for c in cl or []}
        check(st == 200 and got == {"198.51.100.9": inner["id"], "198.51.100.0/26": inner["id"], "198.51.100.128/25": a["id"]},
              "a table's addresses and routes are classified at once; the unknown and the non-addresses left out", cl)

        st, b = admin.patch(f"/contents/{inner['id']}", {"enabled": False})
        st, lk = admin.get("/contents/lookup?address=198.51.100.7")
        check(b["enabled"] is False and lk["content"]["content_id"] == a["id"], "a disabled content tags nothing", lk)

        google = next(c for c in cat["contents"] if c["key"] == "google")
        st, b = admin.delete(f"/contents/{google['id']}")
        check(st == 409, "a shipped content can be disabled, not deleted", b)

        name, pw = f"e2e-cv-{sfx}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": name, "password": pw, "role": "viewer"})
        made_user = u["id"]
        v = Client(args.base)
        v.post("/auth/login", {"username": name, "password": pw})
        st, b = v.get("/contents/lookup?address=198.51.100.200")
        check(st == 200 and b["content"]["content_id"] == a["id"], "a viewer looks addresses up", b)
        st, b = v.post("/contents", {"name": f"e2e viewer {sfx}"})
        st2, _ = v.post("/contents/refresh")
        check(st == 403 and st2 == 403, "a viewer cannot change the catalog nor refresh it", b)

        st, au = admin.get("/audit?action=content.&limit=20")
        acts = {e["action"] for e in au["items"] if e["target"] in (f"e2e cache {sfx}", f"e2e inner {sfx}")}
        check({"content.create", "content.prefixes", "content.update"} <= acts, "the catalog's changes are in the change log", sorted(acts))

        # With the Internet, the shipped contents refresh by themselves; an installation without it skips.
        deadline, g = time.time() + 180, None
        while time.time() < deadline:
            st, c = admin.get("/contents")
            g = next(x for x in c["contents"] if x["key"] == "google")
            if g["prefixes"].get("list", 0) > 0 and g["prefixes"].get("asn", 0) > 0 and not c["refreshing"]:
                break
            time.sleep(2)
        if g and g["prefixes"].get("list", 0) > 0 and g["prefixes"].get("asn", 0) > 0:
            check(True, f"Google's prefixes learned by themselves: {g['prefixes']}")
            st, lk = admin.get("/contents/lookup?address=8.8.8.8")
            check(lk["content"] and lk["content"]["key"] == "google" and lk["content"]["source"] == "list",
                  "8.8.8.8 is Google, by Google's published list over its AS's announcement", lk)
            admin.put(f"/contents/{a['id']}/manual", {"prefixes": ["8.8.8.0/24"]})
            st, lk = admin.get("/contents/lookup?address=8.8.8.8")
            check(lk["content"]["content_id"] == a["id"] and {m["source"] for m in lk["matches"]} >= {"manual", "list", "asn"},
                  "the operator's own prefix wins over the published list and the announcements", lk)
        else:
            print(f"skip    the shipped contents were not refreshed (no Internet?): {g and g['refresh']}")
    finally:
        for cid in made:
            admin.delete(f"/contents/{cid}")
        if made_user:
            admin.delete(f"/users/{made_user}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


class Browser:
    """A browser for the single sign-on (#161): keeps cookies, follows no redirect by itself."""

    def __init__(self, base):
        self.base = base.rstrip("/")
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), _NoRedirect)

    def open(self, url):
        """(status, Location, body) of one request, never followed."""
        if url.startswith("/"):
            url = self.base + url
        try:
            with self.opener.open(urllib.request.Request(url), timeout=40) as r:
                return r.status, r.headers.get("Location"), r.read().decode(errors="replace")
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Location"), e.read().decode(errors="replace")

    def api(self):
        c = Client(self.base)
        c.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        return c


def sso_sign_in(base, provider, email=None, extra="", next_path="/routers"):
    """Start -> the provider (told who signs in) -> the callback. (browser, where the page goes,
    the callback URL)."""
    b = Browser(base)
    st, loc, body = b.open(f"/api/auth/sso/{provider}/start?next={urllib.parse.quote(next_path)}")
    if st != 302:
        return b, None, (st, body[:300])
    q = (f"&mock_user={urllib.parse.quote(email)}" if email else "") + extra
    st, back, body = b.open(loc + q)
    if st != 302 or not back:
        return b, None, (st, body[:300])
    st, _, page = b.open(back)
    m = re.search(r'http-equiv="refresh" content="0;url=([^"]+)"', page)
    return b, (m.group(1).replace("&amp;", "&") if m else None), back


def sso_checks(admin, args):
    """Single sign-on with Microsoft and Google (#161), against the simulated provider."""
    st, before = admin.get("/sso")
    check(st == 200 and set(before.get("simulated", [])) == {"microsoft", "google"},
          "single sign-on settings read; the stack points both providers at the simulated one (SSO_*_ISSUER/AUTHORITY)", before)
    sfx = uuid.uuid4().hex[:6]
    made = []
    try:
        # From nothing: no address, both providers off.
        for p in before["providers"]:
            admin.put(f"/sso/{p['provider']}", {"enabled": False, "client_id": p["client_id"], "tenant": p["tenant"], "clear_secret": True})
        admin.put("/sso", {"public_url": ""})
        st, v = admin.get("/sso")
        check(not any(p["has_secret"] for p in v["providers"]), "a stored client secret can be forgotten", v)
        st, b = Client(args.base).get("/sso")
        check(st == 401, "the configuration is for administrators only", b)
        st, b = admin.put("/sso/google", {"enabled": True, "client_id": "mock-google-client", "client_secret": "x"})
        check(st == 422 and "address" in b["error"]["message"], "a provider is not turned on before prisma-web's address is set", b)
        st, b = admin.put("/sso", {"public_url": "prisma.example.com"})
        check(st == 422, "an address without a scheme is refused", b)
        st, v = admin.put("/sso", {"public_url": args.base})
        check(st == 200 and v["public_url"] == args.base.rstrip("/"), "prisma-web's address is set", v)
        st, b = admin.put("/sso/google", {"enabled": True, "client_id": "mock-google-client"})
        check(st == 422 and "secret" in b["error"]["message"], "turning a provider on needs the client secret", b)
        st, v = admin.put("/sso/google", {"enabled": True, "client_id": "mock-google-client", "client_secret": "mock-google-secret"})
        g = next(p for p in v["providers"] if p["provider"] == "google") if st == 200 else {}
        check(st == 200 and g.get("has_secret") and g.get("offered") and g.get("redirect_uri") == f"{args.base.rstrip('/')}/api/auth/sso/google/callback",
              "Google turned on: the page shows the redirect URI to register", v)
        check("mock-google-secret" not in json.dumps(v) and "mock-google-secret" not in json.dumps(admin.get("/sso")[1]),
              "the client secret is never sent back")
        st, b = admin.put("/sso/microsoft", {"enabled": True, "client_id": "mock-microsoft-client", "client_secret": "mock-microsoft-secret", "tenant": "common"})
        check(st == 422 and "common" in b["error"]["message"], "Microsoft's multi-tenant endpoint (common) is refused", b)
        st, b = admin.put("/sso/microsoft", {"enabled": True, "client_id": "mock-microsoft-client", "client_secret": "mock-microsoft-secret",
                                             "tenant": "00000000-0000-4000-8000-0000000000e2", "auto_create": True})
        check(st == 422 and "domains" in b["error"]["message"], "creating users needs the allowed domains", b)
        st, v = admin.put("/sso/microsoft", {"enabled": True, "client_id": "mock-microsoft-client", "client_secret": "mock-microsoft-secret",
                                             "tenant": "00000000-0000-4000-8000-0000000000e2"})
        check(st == 200, "Microsoft turned on, bound to one tenant", v)
        st, offered = Client(args.base).get("/auth/sso")
        check(st == 200 and [o["provider"] for o in offered] == ["microsoft", "google"], "the sign-in page offers both, to anyone", offered)

        email = f"ana-{sfx}@example.com"
        name, pw = f"e2e-sso-{sfx}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": name, "password": pw, "role": "operator", "email": email.upper()})
        check(st == 201 and u["email"] == email and u["sso"] == [], "a user with an email (kept lowercase), no account linked yet", u)
        made.append(u["id"])
        st, b = admin.post("/users", {"username": f"e2e-sso2-{sfx}", "password": pw, "role": "viewer", "email": email})
        check(st == 409, "an email belongs to one user", b)

        br, to, _ = sso_sign_in(args.base, "google", email)
        st, me = br.api().get("/auth/me")
        check(to == "/routers" and st == 200 and me["username"] == name and me["role"] == "operator",
              "Google signs the user in by the matching email, and goes back to where it was asked", {"to": to, "me": me})
        st, users = admin.get("/users")
        check(next(x for x in users if x["id"] == u["id"])["sso"] == ["google"], "the account is linked to the user")
        br, to, _ = sso_sign_in(args.base, "microsoft", email.replace("ana", "ANA"))
        st, me = br.api().get("/auth/me")
        check(st == 200 and me["username"] == name, "Microsoft signs the same user in by its sign-in name", me)
        st, users = admin.get("/users")
        check(next(x for x in users if x["id"] == u["id"])["sso"] == ["google", "microsoft"], "both accounts are linked")
        st, aud = admin.get(f"/audit?action=auth.login&username={name}&limit=5")
        check(any(e["success"] and e["details"].get("method") == "sso" and e["details"].get("provider") == "microsoft" for e in aud["items"]),
              "the sign-in is in the change log, with the provider", aud["items"][:2])

        br, to, cb = sso_sign_in(args.base, "google", f"nobody-{sfx}@example.com")
        check(to == "/login?sso_error=no_account" and br.api().get("/auth/me")[0] == 401, "an account matching no user is refused, with no session", to)
        _, to, _ = sso_sign_in(args.base, "google", email, "&mock_unverified=1")
        check(to == "/login?sso_error=unverified", "Google with an unverified email is refused", to)
        _, to, _ = sso_sign_in(args.base, "google", email, "&mock_deny=1")
        check(to == "/login?sso_error=denied", "cancelled at the provider: the sign-in page says so", to)

        br, to, cb = sso_sign_in(args.base, "google", email)
        st, _, page = br.open(cb)
        check("sso_error=expired" in page, "a callback used again is refused: the state is used once")
        b2 = Browser(args.base)
        st, loc, _ = b2.open("/api/auth/sso/google/start")
        st, back, _ = b2.open(loc + f"&mock_user={email}")
        st, _, page = Browser(args.base).open(back)
        check("sso_error=expired" in page, "a callback from another browser (no state cookie) is refused")
        b3 = Browser(args.base)
        st, loc, _ = b3.open("/api/auth/sso/google/start?next=//evil.example")
        st, back, _ = b3.open(loc + f"&mock_user={email}")
        st, _, page = b3.open(back)
        check('content="0;url=/"' in page, "a next that leaves prisma-web goes to the start page instead")
        st, _, page = Browser(args.base).open("/api/auth/sso/github/start")
        check(st == 404, "an unknown provider does not exist")

        admin.patch(f"/users/{u['id']}", {"disabled": True})
        _, to, _ = sso_sign_in(args.base, "microsoft", email)
        check(to == "/login?sso_error=disabled", "a disabled user does not sign in by single sign-on", to)
        admin.patch(f"/users/{u['id']}", {"disabled": False})

        st, v = admin.put("/sso/google", {"enabled": True, "client_id": "mock-google-client", "allowed_domains": ["@Example.NET", "example.net"],
                                          "auto_create": True, "default_role": "viewer"})
        g = next(p for p in v["providers"] if p["provider"] == "google") if st == 200 else {}
        check(st == 200 and g["allowed_domains"] == ["example.net"] and g["has_secret"], "domains normalized; the secret kept when not sent", v)
        _, to, _ = sso_sign_in(args.base, "google", email)
        check(to == "/login?sso_error=domain", "with allowed domains, an account from another domain is refused, linked or not", to)
        _, to, _ = sso_sign_in(args.base, "google", f"bia-{sfx}@example.net", "&mock_hd=gmail.com")
        check(to == "/login?sso_error=domain", "an email at the domain that Google does not manage there (hd) is refused", to)
        br, to, _ = sso_sign_in(args.base, "google", f"bia-{sfx}@example.net")
        st, me = br.api().get("/auth/me")
        check(st == 200 and me["username"] == f"bia-{sfx}" and me["role"] == "viewer" and not me["must_change_password"],
              "an account from an allowed domain becomes a user with the role chosen", me)
        new = next(x for x in admin.get("/users")[1] if x["username"] == f"bia-{sfx}")
        made.append(new["id"])
        check(new["email"] == f"bia-{sfx}@example.net" and new["sso"] == ["google"], "the new user carries the email and the link", new)
        st, _ = Client(args.base).post("/auth/login", {"username": f"bia-{sfx}", "password": "sso-only"})
        check(st == 422, "a user made by single sign-on has no password to sign in with")
        st, aud = admin.get(f"/audit?action=user.create&username=bia-{sfx}&limit=2")
        check(aud["items"] and aud["items"][0]["details"].get("via") == "google", "the creation is in the change log", aud["items"][:1])

        st, _ = admin.delete(f"/users/{u['id']}/identities")
        st2, users = admin.get("/users")
        check(st == 204 and next(x for x in users if x["id"] == u["id"])["sso"] == [], "an administrator unlinks a user's accounts")
        admin.put("/sso/google", {"enabled": True, "client_id": "mock-google-client"})
        sso_sign_in(args.base, "google", email)
        admin.patch(f"/users/{u['id']}", {"email": f"other-{sfx}@example.com"})
        st, users = admin.get("/users")
        check(next(x for x in users if x["id"] == u["id"])["sso"] == [], "changing the email drops the accounts linked through the old one")
        _, to, _ = sso_sign_in(args.base, "google", email)
        check(to == "/login?sso_error=no_account", "and the old account no longer signs in as the user", to)

        admin.put("/sso/google", {"enabled": False, "client_id": "mock-google-client"})
        st, offered = Client(args.base).get("/auth/sso")
        check([o["provider"] for o in offered] == ["microsoft"], "a provider turned off is no longer offered", offered)
        _, to, _ = sso_sign_in(args.base, "google", email)
        check(to is None, "nor can it be started")
        st, _, page = Browser(args.base).open("/api/auth/sso/google/start")
        check("sso_error=not_configured" in page, "starting it says it is not configured")
    finally:
        for uid in made:
            admin.delete(f"/users/{uid}")
        for p in before.get("providers", []):
            admin.put(f"/sso/{p['provider']}", {"enabled": False, "client_id": p["client_id"], "tenant": p["tenant"],
                                                "allowed_domains": p["allowed_domains"], "auto_create": p["auto_create"], "default_role": p["default_role"]})
        admin.put("/sso", {"public_url": before.get("public_url", "")})


def access_checks(admin, args):
    """Per-router access (#6): two routers, a viewer raised on one and hidden from the other."""
    sfx = uuid.uuid4().hex[:6]
    made_routers, made_user = [], None
    try:
        for n in ("a", "b"):
            st, r = admin.post("/routers", {"name": f"e2e-acc-{n}-{sfx}", "api_url": args.mock})
            check(st == 201, f"router {n} for the access checks", r)
            made_routers.append(r["id"])
        ra, rb = made_routers
        name, pw = f"e2e-acc-{sfx}", uuid.uuid4().hex
        st, u = admin.post("/users", {"username": name, "password": pw, "role": "viewer"})
        check(st == 201, "a viewer for the access checks", u)
        made_user = u["id"]
        v = Client(args.base)
        v.post("/auth/login", {"username": name, "password": pw})

        st, b = v.post(f"/routers/{ra}/config/candidates")
        check(st == 403, "with no grant the global role applies: a viewer cannot open a change", b)
        st, b = v.post(f"/routers/{ra}/clear", {"target": "interface_counters"})
        check(st == 403, "nor clear anything on the router (#48)", b)
        st, b = sse(v, f"/routers/{ra}/logging/watch?seconds=3")
        check(st == 403, "nor watch the CGNAT log, which says who had which address (#49)", b)
        st, b = v.get(f"/routers/{ra}/cgnat/translation?address=203.0.113.70&port=8443")
        check(st == 403, "nor look up who used a public address (#63)", b)
        st, b = v.get(f"/routers/{ra}/cgnat/top")
        check(st == 200, "but reads the other CGNAT screens", b)
        st, b = sse(v, f"/routers/{ra}/probe/ping", {"host": "192.0.2.1", "count": 1})
        check(st == 403, "nor run a probe from the router (#64)", b)
        st, b = admin.put(f"/users/{made_user}/access/{ra}", {"role": "operator"})
        check(st == 204, "admin raises the viewer to operator on router a", b)
        st, b = admin.put(f"/users/{made_user}/access/{rb}", {"role": "none"})
        check(st == 204, "admin hides router b from the viewer", b)

        listed = {r["id"]: r for r in v.get("/routers")[1]}
        check(ra in listed and rb not in listed and listed[ra]["my_role"] == "operator",
              "the router list shows a with the raised role and leaves b out", list(listed.values()))
        status_ids = {r["id"] for r in v.get("/routers/status")[1]}
        check(ra in status_ids and rb not in status_ids, "the fleet status leaves the hidden router out")
        st, b = v.get(f"/routers/{rb}/system")
        check(st == 404, "a hidden router answers as if it did not exist", b)
        st, c = v.post(f"/routers/{ra}/config/candidates")
        check(st == 200, "raised to operator on router a, the viewer opens a change there", c)
        st, b = v.post(f"/routers/{ra}/system/reboot", {"confirm": "e2e"})
        check(st == 403, "an operator may not reboot the router: an administrator's (#50)", b)
        v.delete(f"/routers/{ra}/config/candidates/{c['candidate_id']}")
        st, b = v.patch(f"/routers/{ra}", {"description": "nope"})
        check(st == 403, "a per-router grant never gives the router's registration", b)

        st, acc = admin.get(f"/users/{made_user}/access")
        roles = {x["router_id"]: x["role"] for x in acc}
        check(roles.get(ra) == "operator" and roles.get(rb) == "none", "the user's access is listed per router", acc)
        st, b = admin.put(f"/users/{made_user}/access/{ra}", {"role": None})
        check(st == 204, "admin revokes the grant on router a", b)
        st, b = v.post(f"/routers/{ra}/config/candidates")
        check(st == 403, "after the revoke the global role applies again", b)
        st, log = admin.get(f"/audit?action=user.access&limit=10")
        mine = [e for e in log["items"] if e["target"] == name]
        check({"user.access.grant", "user.access.revoke"} <= {e["action"] for e in mine},
              "the change log records granting and revoking access", mine)
        st, b = admin.put(f"/users/{admin.get('/auth/me')[1]['id']}/access/{ra}", {"role": "none"})
        check(st == 422, "a global administrator cannot be limited per router", b)
    finally:
        if made_user:
            admin.delete(f"/users/{made_user}")
        for rid in made_routers:
            admin.delete(f"/routers/{rid}")


def self_update_checks(admin, args, password):
    """prisma-web's own update (#103) on the test stack: the version to everyone, the releases, an
    update only for a global administrator with the password again and a newer version typed twice,
    one at a time, its phases streamed (from where a reconnect left off), and every request and
    outcome in the audit log. The version asked for (99.0.0) does not exist: the updater refuses it
    before touching anything."""
    st, v = admin.get("/system/version")
    st2, h = admin.get("/health")
    check(st == 200 and v["version"] == h["version"], "GET /system/version: the installed version", v)
    st, r = admin.get("/system/releases")
    check(st == 200 and r["installed"] == v["version"] and isinstance(r["reachable"], bool)
          and (r["reachable"] or r.get("error")) and all(x["tag"] != v["version"] for x in r["releases"]),
          "GET /system/releases: the newer releases, or why GitHub cannot be reached (never 'up to date' then)", r)
    wait_for(lambda: (lambda b: (b[1] and b[1].get("updater"), b[1]))(admin.get("/system/update")), "the updater is running (its heartbeat is fresh)")

    sfx = uuid.uuid4().hex[:6]
    name, pw = f"e2e-upd-{sfx}", uuid.uuid4().hex
    st, u = admin.post("/users", {"username": name, "password": pw, "role": "operator"})
    check(st == 201, "an operator for the update checks", u)
    try:
        o = Client(args.base)
        o.post("/auth/login", {"username": name, "password": pw})
        st, b = o.get("/system/version")
        check(st == 200 and b["version"] == v["version"], "an operator sees the installed version", b)
        st, b = o.post("/system/update", {"version": "99.0.0", "confirm": "99.0.0", "password": pw})
        check(st == 403, "an operator cannot start an update", b)
    finally:
        admin.delete(f"/users/{u['id']}")
    st, b = admin.post("/system/update", {"version": "99.0.0", "confirm": "99.0.0", "password": "not-the-password"})
    check(st == 422 and "wrong password" in errmsg(b), "the administrator's password is asked again", b)
    st, b = admin.post("/system/update", {"version": "99.0.0", "confirm": "99.0", "password": password})
    check(st == 422 and "type the version (99.0.0) to confirm" in errmsg(b), "the version is typed again", b)
    st, b = admin.post("/system/update", {"version": "0.1.0", "confirm": "0.1.0", "password": password})
    check(st == 422 and "only goes forward" in errmsg(b), "a downgrade is refused", b)

    st, b = admin.post("/system/update", {"version": "99.0.0", "confirm": "99.0.0", "password": password})
    check(st == 202 and b.get("id"), "a newer version is handed to the updater (202)", b)
    uid = b["id"]
    st, b2 = admin.post("/system/update", {"version": "99.0.0", "confirm": "99.0.0", "password": password})
    check(st == 409, "one update at a time: a second request while one runs is refused (409)", b2)
    st, events = sse(admin, f"/system/update/{uid}")
    phases = [json.loads(d)["phase"] for _, d in events] if st == 200 else events
    check(st == 200 and phases[:2] == ["requested", "verifying"] and phases[-1] == "refused"
          and "release 99.0.0 does not exist" in json.loads(events[-1][1])["message"],
          "the phases stream until the updater refuses a release that does not exist", phases)
    req = urllib.request.Request(admin.base + f"/api/system/update/{uid}", headers={"Last-Event-ID": "1"})
    with admin.opener.open(req, timeout=30) as r:
        ids = [l.decode().split(":", 1)[1].strip() for l in r if l.startswith(b"id:")]
    check(ids == [str(i) for i in range(2, len(phases))], "a reconnect gets the phases after the last it had (Last-Event-ID)", ids)
    st, cur = admin.get("/system/update")
    check(st == 200 and cur["last"]["id"] == uid and not cur["busy"], "the last update is kept, and the updater is free again", cur)

    def audited():
        st, log = admin.get("/audit?action=system.update&limit=20")
        outcomes = [(e["details"].get("outcome"), e["success"]) for e in log["items"] if e["details"].get("version") in ("99.0.0", "0.1.0")]
        want = {("refused", False), ("requested", True)}
        ok = want <= set(outcomes) and any(e["details"].get("id") == uid and e["details"].get("outcome") == "refused" for e in log["items"])
        return ok, outcomes
    wait_for(audited, "the audit log records each request, refused ones included, and the updater's outcome")


def read_only_checks(admin, args):
    """A certificate the box maps to a read-only login (#28): shown, and refused by the back itself."""
    st, r = admin.post("/routers", {"name": f"e2e-ro-{uuid.uuid4().hex[:6]}", "api_url": args.tls_mock, "tls_profile": "dev/readonly", "tls_server_name": args.server_name})
    check(st == 201, "router registered with a read-only certificate", r)
    try:
        f = wait_for(
            lambda: (lambda s: (bool(s) and s[0]["online"] and s[0].get("access") is not None, s))(
                [x for x in admin.get("/routers/status")[1] if x["id"] == r["id"]]
            ),
            "fleet status carries the account's role",
        )[0]
        a = f["access"]
        check(a["account"] == "noc" and a["role"] == "read-only" and not a["can_configure"], f"role of the read-only certificate ({a['account']}: {a['role']})", a)
        st, b = admin.post(f"/routers/{r['id']}/config/candidates")
        check(st == 403 and b["error"]["code"] == "router_read_only" and "read-only" in b["error"]["message"],
              "the back refuses a candidate for a read-only account before asking the box", b)
    finally:
        admin.delete(f"/routers/{r['id']}")


def cgnat_operator_checks(admin, args):
    """A certificate the box maps to a cgnat-operator (#41): it changes nat > cgnat and nothing else."""
    st, r = admin.post("/routers", {"name": f"e2e-cg-{uuid.uuid4().hex[:6]}", "api_url": args.tls_mock, "tls_profile": "dev/cgnat", "tls_server_name": args.server_name})
    check(st == 201, "router registered with a cgnat-operator certificate", r)
    try:
        f = wait_for(
            lambda: (lambda s: (bool(s) and s[0]["online"] and s[0].get("access") is not None, s))(
                [x for x in admin.get("/routers/status")[1] if x["id"] == r["id"]]
            ),
            "fleet status carries the cgnat-operator's role",
        )[0]
        a = f["access"]
        check(a["role"] == "cgnat-operator" and not a["can_configure"] and a["can_configure_cgnat"], f"role of the CGNAT certificate ({a['account']}: {a['role']})", a)
        R = f"/routers/{r['id']}/config/candidates"
        st, c = admin.post(R)
        check(st == 200, "a cgnat-operator opens a candidate", c)
        C = f"{R}/{c['candidate_id']}"
        st, b = admin.post(f"{C}/edit", {"path": ["nat", "cgnat", "pool RFC6598"], "lines": ["max-blocks 4"]})
        check(st == 200, "a cgnat-operator changes a pool", b)
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mtu 9000"]})
        check(st == 403 and b["error"]["code"] == "router_forbidden" and "cgnat-operator" in b["error"]["message"],
              "the box refuses a cgnat-operator's change outside nat > cgnat", b)
        admin.delete(C)
    finally:
        admin.delete(f"/routers/{r['id']}")


PPPOE_SECRET = "e2e-dial-s3cret"


def pppoe_client_checks(admin, R):
    """A WAN that dials by PPPoE (Prisma 0.157.5, #109): written as fields, its password write-only
    and never shown, refused as the box's commit check refuses it, and the session the box dials
    (Interface.pppoe, and its own pppoe-client<n> row)."""
    st, c = admin.post(f"{R}/config/candidates")
    cid = c["candidate_id"]
    C = f"{R}/config/candidates/{cid}"
    T = f"{R}/config/typed/{cid}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface wan0"], "lines": ["pppoe username branch1"]})
        check(st == 422 and "'ipv4 address pppoe' comes first" in json.dumps(b), "a pppoe statement on a WAN that does not dial is refused", b)
        fields = ["ipv4", "ipv4_pppoe", "pppoe_username", "pppoe_distance"]
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "ipv4": [], "ipv4_pppoe": True, "pppoe_username": "branch1", "pppoe_distance": 10}, "fields": fields})
        st2, chk = admin.post(f"{C}/check")
        check(st == 200 and b.get("lines", [None])[0] == "ipv4 address pppoe" and not chk.get("passed") and "no pppoe password" in json.dumps(chk),
              "SetConfig: the WAN dials first; with no password the commit check refuses it", (b, chk))
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "pppoe_password": PPPOE_SECRET}, "fields": ["pppoe_password"]})
        st2, chk = admin.post(f"{C}/check")
        st3, d = admin.get(f"{C}/compare")
        check(st == 200 and PPPOE_SECRET not in json.dumps(b) and "pppoe password <set, not shown>" in json.dumps(b) and chk.get("passed"),
              "the password is taken, never echoed in the reply", (b, chk))
        check(st3 == 200 and "+  pppoe password <set, not shown>" in d["diff"] and PPPOE_SECRET not in d["diff"], "nor in the diff", d.get("diff"))
        st, t = admin.get(f"{R}/config/typed?areas=interfaces&candidate={cid}")
        ti = next((i for i in (t or {}).get("interfaces", []) if i["name"] == "wg0"), {})
        check(st == 200 and ti.get("ipv4_pppoe") is True and ti.get("pppoe_username") == "branch1" and ti.get("pppoe_password_set") is True and not ti.get("pppoe_password")
              and ti.get("pppoe_distance") == 10, "GetConfig: the WAN's statements, the password only as set", ti)
        st, b = admin.post(f"{T}/set", {"interface": {"name": "wg0", "ipv4_dhcp": True}, "fields": ["ipv4_dhcp"]})
        st2, chk = admin.post(f"{C}/check")
        check(not chk.get("passed") and "an IPv4 address is dialled, leased or typed - one of them" in json.dumps(chk), "dialled and leased is refused", chk)
    finally:
        admin.delete(C)

    wan = ["interface wg0"]
    chk, st, b = commit_lines(admin, R, [(wan, ["no ipv4 address 10.8.0.1/24", "ipv4 address pppoe", "pppoe username branch1", f"pppoe password {PPPOE_SECRET}",
                                                "pppoe default-route distance 10"])], "e2e: wg0 dials by PPPoE", acknowledge_diverge=True)
    check(chk.get("passed") and st == 200 and PPPOE_SECRET not in json.dumps(b), "a WAN by PPPoE commits; the answer never carries the password", (chk, b))
    try:
        st, ifs = admin.get(f"{R}/interfaces")
        by = {i["name"]: i for i in (ifs or {}).get("interfaces", [])}
        s = (by.get("wg0") or {}).get("pppoe") or {}
        check(st == 200 and s.get("state") == "up" and s.get("username") == "branch1" and s.get("distance") == 10 and s.get("preferred") is True
              and s.get("session_interface") == "pppoe-client0" and s.get("address") and s.get("last_failure_seconds") == -1,
              "ListInterfaces: the session up, its default route preferred over wan1's lease", s)
        check((by.get("wan1", {}).get("dhcp") or {}).get("preferred") is False, "the lease's route is no longer the preferred one", by.get("wan1"))
        check(by.get("pppoe-client0", {}).get("addresses") == [f"{s.get('address')}/32"], "the session's own interface, its address a /32", by.get("pppoe-client0"))
        check(not any(i.get("pppoe") for n, i in by.items() if n != "wg0"), "an interface that does not dial has no session", [n for n, i in by.items() if i.get("pppoe")])
        st, running = admin.get(f"{R}/config/running")
        check(st == 200 and " pppoe password <set, not shown>" in running["text"] and PPPOE_SECRET not in running["text"] and "interface pppoe-client" not in running["text"],
              "the running configuration masks it, and has no block for the session's interface", None)
        st, a = admin.get("/audit?limit=20")
        check(st == 200 and PPPOE_SECRET not in json.dumps(a), "nor does the audit log hold it", None)
    finally:
        chk, st, b = commit_lines(admin, R, [(wan, ["no ipv4 address pppoe", "ipv4 address 10.8.0.1/24"])], "e2e: wg0 typed again", acknowledge_diverge=True)
        check(st == 200, "wg0 back to its typed address", (chk, b))
        st, t = admin.get(f"{R}/config/typed?areas=interfaces")
        ti = next((i for i in (t or {}).get("interfaces", []) if i["name"] == "wg0"), {})
        check(not ti.get("ipv4_pppoe") and not ti.get("pppoe_username") and not ti.get("pppoe_password_set"), "no ipv4 address pppoe takes every pppoe statement", ti)


def steering_checks(admin, R):
    """Steering by prefix and DSCP (Prisma 0.157.4, #109): the seeded rules - a branch's network over
    tun1, steering, and voice over tun2, fallen back as tun2 is demoted - read as fields and as the
    box says they steer, written as lines and refused as the commit check refuses them."""
    st, s = admin.get(f"{R}/steering")
    by = {r["name"]: r for r in (s or {}).get("rules", [])}
    net, voice = by.get("BRANCH-NET", {}), by.get("VOICE", {})
    check(st == 200 and s.get("interfaces") == ["lan0"] and not s.get("unreadable") and net.get("state") == "steering" and net.get("via") == "tun1"
          and net.get("destination") == "10.20.0.0/16" and net.get("packets", -1) >= 0, "ListSteeringRules: a rule steering over a good tunnel, its packets counted", s)
    check(voice.get("state") == "fallen back" and re.fullmatch(r"tun2 demoted: latency 9\d\.\d ms over 60 ms", voice.get("reason", "")) and voice.get("dscp") == "ef",
          "a rule over a demoted tunnel has fallen back, with the tunnel's reason", voice)
    st, t = admin.get(f"{R}/config/typed?areas=steering")
    check(st == 200 and t.get("steering") == {"interfaces": ["lan0"], "rules": [
        {"name": "BRANCH-NET", "destination": "10.20.0.0/16", "dscp": "", "via": "tun1"}, {"name": "VOICE", "destination": "", "dscp": "ef", "via": "tun2"}]},
          "GetConfig area steering: the interfaces and each rule, a match not said empty", t.get("steering"))
    st, running = admin.get(f"{R}/config/running")
    check("traffic-steering\n interface lan0\n rule BRANCH-NET\n  match destination 10.20.0.0/16\n  via tun1" in running.get("text", ""), "the block in the running configuration", None)

    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["traffic-steering", "rule BAD"], "lines": ["match dscp 99"]})
        check(st == 422 and "invalid DSCP 99" in json.dumps(b), "a DSCP out of range is refused by the VTY", b)
        st, b = admin.post(f"{C}/edit", {"path": ["traffic-steering", "rule BAD"], "lines": ["match dscp 46", "via tun9"]})
        st, b = admin.post(f"{C}/edit", {"path": ["traffic-steering", "rule LAN"], "lines": ["match destination 192.168.10.0/25", "via tun0"]})
        st2, chk = admin.post(f"{C}/check")
        text = json.dumps(chk)
        check(st == 200 and not chk.get("passed") and "rule BAD: via tun9: the configuration has no tun9" in text and "rule BAD has rule VOICE's match" in text
              and "192.168.10.0/25 is inside 192.168.10.0/24, connected on lan0" in text, "a missing tunnel, a twin match and a connected subnet are refused", chk)
    finally:
        admin.delete(C)

    rule = ["traffic-steering", "rule E2E-WEB"]
    chk, st, b = commit_lines(admin, R, [(rule, ["match destination 198.51.100.128/25", "match dscp af41", "via tun0"])], "e2e: a steering rule", acknowledge_diverge=True)
    check(chk.get("passed") and st == 200, "a rule over tun0 commits", (chk, b))
    try:
        st, s = admin.get(f"{R}/steering")
        r = next((x for x in (s or {}).get("rules", []) if x["name"] == "E2E-WEB"), {})
        check(r.get("state") == "steering" and r.get("dscp") == "af41", "it steers over tun0, measured good", r)
    finally:
        chk, st, b = commit_lines(admin, R, [(["traffic-steering"], ["no rule E2E-WEB"])], "e2e: the steering rule removed", acknowledge_diverge=True)
        check(st == 200, "the rule removed", b)
    st, s = admin.get(f"{R}/steering")
    check(not any(x["name"] == "E2E-WEB" for x in (s or {}).get("rules", [])), "and gone from the list", s)


def commit_lines(admin, R, edits, comment, **acks):
    """One candidate with the edits, checked and committed; returns the check and the commit's answer."""
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    for path, lines in edits:
        st, b = admin.post(f"{C}/edit", {"path": path, "lines": lines})
        check(st == 200, f"edit {' > '.join(path)}: {' ; '.join(lines)}", b)
    st, chk = admin.post(f"{C}/check")
    st, b = admin.post(f"{C}/commit", {"comment": comment, **acks})
    if st != 200:
        admin.delete(C)
    return chk, st, b


def transceiver_checks(admin, R):
    """`show interface transceiver` (Prisma 0.151.15, #76), on the mock that reports 0.151.15."""
    st, b = admin.get(f"{R}/transceivers")
    by = {t["name"]: t for t in (b or {}).get("transceivers", [])}
    check(st == 200 and b["dataplane_answered"] and {"DDM", "NO_DDM", "COPPER", "ABSENT"} <= {t["status"] for t in by.values()} and b.get("text"),
          "ListTransceivers answers each port's module, its status by name, and the screen", {n: t["status"] for n, t in by.items()})
    w = by.get("wan0", {})
    rx = (w.get("lanes") or [{}])[0].get("rx_power_mw") or {}
    check(w.get("vendor") and w.get("wavelength_nm") == 850 and w["temperature_c"]["level"] == "NORMAL" and rx.get("known") and rx.get("thresholds_known")
          and rx.get("level") == "NORMAL" and rx.get("dbm") < 0, "a module with diagnostics: its identity, and each level by name with its thresholds", rx)
    check(by["lan0"]["lanes"][0]["rx_power_mw"]["level"] == "LOW_WARNING", "a dirty fibre reads past its low warning", by["lan0"]["lanes"][0]["rx_power_mw"])
    check(by["lan2"]["why"] and not by["lan2"]["lanes"], "an empty cage says why it has no levels", by["lan2"])
    st, b = admin.get(f"{R}/transceivers?names=wan0,nope")
    check(st == 200 and [t["name"] for t in b["transceivers"]] == ["wan0"] and b["missing"] == ["nope"], "names narrows it; a name that is not a port is in missing", b.get("missing"))
    admin.post(f"{R}/show", {"command": "mock transceiver wan0 rx 0"})
    try:
        st, b = admin.get(f"{R}/transceivers?names=wan0")
        rx = b["transceivers"][0]["lanes"][0]["rx_power_mw"]
        check(rx["no_light"] and rx["dbm"] == 0 and rx["level"] == "LOW_ALARM", "no light is 0 mW, a low alarm, with no dBm", rx)
    finally:
        admin.post(f"{R}/show", {"command": "mock transceiver wan0 rx 0.48"})


def interface_drops_checks(admin, R):
    """`show interface drops` through the API (Prisma 0.158.10, prismarouting #670, #115)."""
    st, b = admin.get(f"{R}/interfaces/drops")
    by = {i["name"]: i for i in (b or {}).get("interfaces", [])}
    check(st == 200 and {"wan0", "lan0", "lan0.20"} <= set(by) and b.get("text") and b.get("elsewhere"),
          "GetInterfaceDrops answers each interface that dropped, the reasons no one interface owns, and the screen", sorted(by))
    check(all(i["explained"] + i["unexplained"] == i["own_drops"] and i["explained"] == sum(r["count"] for r in i["reasons"]) for i in by.values()),
          "each interface's reasons and remainder add up to its own drops", {n: (i["own_drops"], i["explained"], i["unexplained"]) for n, i in by.items()})
    w = by.get("wan0", {})
    check(w.get("unexplained", 0) > 0 and [r["verdict"] for r in w.get("reasons", [])] == ["expected", "look"] and w["reasons"][0]["count"] >= w["reasons"][1]["count"],
          "wan0's reasons come largest first, each with the box's verdict, and part is unexplained", w.get("reasons"))
    check(by["lan0"]["drops"] == by["lan0"]["own_drops"] + by["lan0.20"]["own_drops"], "a parent's drops include its sub-interface's", (by["lan0"]["drops"], by["lan0"]["own_drops"]))


def bgp_detail_checks(admin, R):
    """Everything about a BGP session (#118): the summary, `show bgp neighbor` as fields, its configuration."""
    n = next(x for x in admin.get(f"{R}/bgp")[1]["neighbors"] if x["state"] == "Established" and not x.get("dynamic"))
    st, b = admin.get(f"{R}/bgp/neighbor?peer={n['peer']}")
    d = (b or {}).get("detail") or {}
    check(st == 200 and b["summary"]["peer"] == n["peer"] and d.get("state") == "Established" and d.get("remote_as") == n["remote_as"]
          and d.get("state_for", "").startswith("up for"), "a session's detail: its state, how long, and the AS the summary says", {k: d.get(k) for k in ("state", "state_for", "remote_as")})
    check(d.get("hold_time") == 180 and d.get("keepalive") == 60 and d.get("local_port") == 179 and d.get("foreign_host") == n["peer"] and d.get("round_trip_ms") is not None,
          "its timers and both ends of the connection", d)
    check(any(m["kind"] == "Keepalives" and m["sent"] > 0 for m in d.get("messages", [])) and any(c["name"] == "4 Byte AS" for c in d.get("capabilities", [])),
          "its messages and the capabilities exchanged", (d.get("messages"), d.get("capabilities")))
    f = (d.get("families") or [{}])[0]
    check(f.get("accepted") == n["prefixes_received"] and f.get("sent") is not None and d.get("last_reset") and d.get("connections_established"),
          "per address family what was accepted and sent, and the last reset", (f, d.get("last_reset")))
    check(any(c["line"] == f"neighbor {n['peer']} remote-as {n['remote_as']}" for c in b["config"]) and b.get("text", "").startswith("BGP neighbor is"),
          "its configuration lines and the router's own words", b["config"])
    st, b = admin.get(f"{R}/bgp/neighbor?peer=192.0.2.1;reload")
    check(st == 422, "a peer that is not an address or an interface is refused before the box", b)
    st, b = admin.get(f"{R}/bgp/neighbor?peer=192.0.2.99")
    check(st == 404, "a peer the router has no session with is 404", b)


def schedule_checks(admin, R, router_id):
    """`commit at` and `system reboot at` (Prisma 0.159.0, prismarouting #666, #117)."""
    name = next(r["name"] for r in admin.get("/routers")[1] if r["id"] == router_id)
    st, sc = admin.get(f"{R}/schedule")
    check(st == 200 and not sc["commit"]["scheduled"] and not sc["reboot"]["scheduled"] and sc.get("text"), "GetSchedule answers: nothing scheduled", sc)
    rev = admin.get(f"{R}/config/running")[1]["revision"]
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["description e2e scheduled"]})
        check(st == 200, "a change staged to schedule", b)
        st, b = admin.post(f"{C}/commit", {"at": "in 2 hours", "confirmed_minutes": 5})
        check(st == 422 and "confirm window" in errmsg(b), "a scheduled change with a confirm window is refused before the box", b)
        st, b = admin.post(f"{C}/commit", {"at": "04:00\nrollback 1"})
        check(st == 422, "a moment is one line", b)
        st, b = admin.post(f"{C}/commit", {"at": "25:00", "comment": "e2e: tonight"})
        check(400 <= st < 500 and "not a time" in errmsg(b), "a moment the box cannot read is refused in its words", b)
        st, b = admin.post(f"{C}/commit", {"at": "in 2 hours", "comment": "e2e: tonight"})
        check(st == 200 and "scheduled for" in b["output"], "a change is scheduled: the box says when", b)
    finally:
        admin.delete(C)
    check(admin.get(f"{R}/config/running")[1]["revision"] == rev, "nothing was applied now", rev)
    st, sc = admin.get(f"{R}/schedule")
    check(sc["commit"]["scheduled"] and sc["commit"]["when"] and sc["commit"]["by"], "the schedule lists the change, its moment and who asked", sc["commit"])
    st, aud = admin.get(f"/audit?router_id={router_id}&action=config.commit_scheduled&limit=5")
    items = (aud or {}).get("items") or []
    det = (items[0].get("details") if items else None) or {}
    check(det.get("at") == "in 2 hours" and det.get("comment") == "e2e: tonight" and "description e2e scheduled" in det.get("diff", ""),
          "the change log records the scheduled change, its moment, its comment and its diff", det)
    st, b = admin.post(f"{R}/system/shutdown", {"confirm": name, "force": False, "at": "tomorrow 03:00"})
    check(st == 422 and "only a reboot" in errmsg(b), "a shutdown cannot be scheduled", b)
    st, b = admin.post(f"{R}/system/reboot", {"confirm": name, "force": False, "at": "tomorrow 03:00"})
    check(st == 200 and "scheduled for" in b["output"], "a reboot is scheduled for tomorrow 03:00", b)
    s = next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    check(s["online"] and not s.get("maintenance"), "a scheduled reboot puts nothing in maintenance now", s.get("maintenance"))
    st, sc = admin.get(f"{R}/schedule")
    check(sc["reboot"]["scheduled"] and sc["commit"]["scheduled"], "both wait", sc)
    st, b = admin.post(f"{R}/clear", {"target": "schedule_commit"})
    check(st == 200 and b["command"] == "clear schedule commit" and "cancelled" in b["output"], "the scheduled change is cancelled", b)
    st, b = admin.post(f"{R}/clear", {"target": "schedule_all", "name": "x"})
    check(st == 422, "a schedule is cancelled by what it does: no name", b)
    st, b = admin.post(f"{R}/clear", {"target": "schedule_all"})
    check(st == 200 and b["command"] == "clear schedule", "everything scheduled is cancelled", b)
    st, sc = admin.get(f"{R}/schedule")
    check(not sc["commit"]["scheduled"] and not sc["reboot"]["scheduled"], "nothing waits now", sc)


def system_load_checks(admin, R):
    """`show system load` through the API (Prisma 0.158.11, prismarouting #671, #116), on demand."""
    t0 = time.time()
    st, b = admin.get(f"{R}/system/load?seconds=1")
    took = time.time() - t0
    busiest = max((b or {}).get("workers", []), key=lambda w: w["busy_ratio"], default={})
    check(st == 200 and b["window_seconds"] == 1 and b["busiest_worker"] == busiest.get("worker") and b["busiest_pps_in"] == busiest.get("pps_in") and b.get("text"),
          "GetSystemLoad names the busiest worker over the window asked, with the screen", {k: b.get(k) for k in ("window_seconds", "busiest_worker", "busiest_busy_ratio")} if b else b)
    check(b["headroom_known"] and b["headroom_floor_pps"] > 0 and b["cards"] and b["buffers_total"] >= b["buffers_used"] > 0,
          "over 5% busy it gives a headroom floor, the cards' losses and the buffer pool", (b["headroom_floor_pps"], b["buffers_used"]))
    check(took >= 1, f"it takes the window to answer ({took:.1f} s)")
    for bad in ("0", "11", "x"):
        st, e = admin.get(f"{R}/system/load?seconds={bad}")
        check(st == 422, f"a window of {bad!r} is refused before the box: 1 to 10 seconds", e)


def commit_deadline_checks(admin, R):
    """A commit that takes longer than 10 s (Prisma 0.152.7, a VRF move waiting for zebra, #84)."""
    st, b = admin.post(f"{R}/show", {"command": "mock commit-delay 12"})
    check(st == 200, "mock: the next commit takes 12 s", b)
    t0 = time.time()
    chk, st, b = commit_lines(admin, R, [(["system", "logging"], ["host 192.0.2.84"])], "e2e: a slow commit")
    took = time.time() - t0
    check(st == 200 and took >= 12, f"a commit that takes {took:.0f} s succeeds: prisma-web waits for it", b)
    commit_lines(admin, R, [(["system", "logging"], ["no host 192.0.2.84"])], "e2e: undo the slow commit")
    st, b = admin.get(f"{R}/events?kind=vrf-settle")
    check(st == 200, "vrf-settle is a kind the box's log takes", b)


def management_checks(admin, R):
    """Management in a VRF of its own (Prisma 0.152.4, #82), on the mock that reports 0.152.4."""
    st, sy = admin.get(f"{R}/system")
    m = sy.get("management") or {}
    check(st == 200 and m.get("vrf") == "" and m.get("table") == 0 and m.get("known") and m.get("in_effect") and sy.get("management_text"),
          "GetSystem says management lives in the main table, in effect", m)
    chk, st, b = commit_lines(admin, R, [(["system", "management"], ["vrf E2E-MGMT"])], "e2e: management in a vrf it has not got")
    check(st == 409 and "is not a vrf of this box" in errmsg(b), "a management VRF the box has not got is refused at commit, in its words", b)
    chk, st, b = commit_lines(admin, R, [(["vrf E2E-MGMT table 100"], ["description e2e"]), (["system", "management"], ["vrf E2E-MGMT"])], "e2e: management in a vrf")
    check(st == 200, "management moves into a VRF of the box", b)
    try:
        st, sy = admin.get(f"{R}/system")
        m = sy.get("management") or {}
        check(m.get("vrf") == "E2E-MGMT" and m.get("table") == 100 and m.get("ipv4_table") == 100 and m.get("interfaces") and m.get("listeners_answer_on_vrf"),
              "and GetSystem says its VRF, the table, where the box's own traffic goes and the interfaces in it", m)
    finally:
        commit_lines(admin, R, [(["system", "management"], ["no vrf"]), ([], ["no vrf E2E-MGMT table 100"])], "e2e: management back to the main table")
    st, sy = admin.get(f"{R}/system")
    check((sy.get("management") or {}).get("vrf") == "", "and back in the main table", sy.get("management"))


def box_log_checks(admin, R):
    """`show log` and why each start (Prisma 0.151.14, #75), on the mock that reports 0.151.14."""
    st, b = admin.get(f"{R}/events")
    kinds = [e["kind"] for e in (b or {}).get("events", [])]
    check(st == 200 and "boot" in kinds and b.get("text"), "ListEvents answers the box's record, the boot in it, and show log's screen", kinds[:5])
    commits = [e for e in b["events"] if e["kind"] == "commit"]
    check(commits and commits[-1]["source"] == "api" and commits[-1]["origin"] == "the API" and commits[-1]["account"] and commits[-1]["time"],
          "a commit through the API is in it, with its account, origin and time", commits[-1:])
    st, b = admin.get(f"{R}/events?last=1")
    check(st == 200 and len(b["events"]) == 1 and b["events"][0]["kind"] == kinds[-1], "last=1 is the newest one", b["events"])
    st, b = admin.get(f"{R}/events?source=api&since=1h")
    check(st == 200 and b["events"] and all(e["source"] == "api" for e in b["events"]), "source and since filter it", len(b.get("events", [])))
    st, b = admin.get(f"{R}/events?since=yesterday")
    check(st == 422 and "is not a time" in errmsg(b), "a since the box does not take is refused, in its words", b)
    # Phase 2 (0.152.0, #78): what the box sees happen, by kind, with subject and reason.
    admin.post(f"{R}/show", {"command": "mock bfd down 192.168.10.2"})
    admin.post(f"{R}/show", {"command": "mock bfd up 192.168.10.2"})
    st, b = admin.get(f"{R}/events?kind=bfd&last=2")
    ev = b.get("events", []) if st == 200 else []
    check(len(ev) == 2 and all(e["kind"] == "bfd" and e["subject"] == "192.168.10.2" for e in ev) and ev[0]["reason"] == "control detection time expired"
          and ev[0]["severity"] == "warning", "kind=bfd lists a session's down and up, its subject and why it went down", ev)
    st, b = admin.get(f"{R}/events?kind=login")
    ev = b.get("events", []) if st == 200 else []
    check(any(e["account"] == "admin" and e["origin"].startswith("ssh ") for e in ev) and any(e["reason"] == "authentication failed" for e in ev),
          "kind=login lists a login with its account and origin, and a failed one with why", ev)
    st, b = admin.get(f"{R}/events?kind=weather")
    check(st == 422 and "is not a kind" in errmsg(b), "a kind the box does not record is refused, in its words", b)
    # Phase 3 (0.152.2, #79): what stands at start, the stream, remote syslog.
    st, b = admin.get(f"{R}/events?kind=transceiver")
    stand = [e for e in b.get("events", []) if e["text"].startswith("standing at start: ")]
    check(stand and stand[0]["subject"] == "lan0" and stand[0]["reason"] == "rx power low-warning",
          "a condition already wrong at the boot is said once, standing at start, with its subject and why", stand[:1])
    triggered = []
    def flip(evs):
        if not triggered and any(e == "open" for e, _ in evs):
            triggered.append(1)
            admin.post(f"{R}/show", {"command": "mock bfd down 192.168.10.2"})
    got = lambda evs: any(e == "event" for e, _ in evs)
    try:
        st, evs = sse_until(admin, f"{R}/events/watch?kind=bfd", got, timeout=15, on_open=flip)
        streamed = [json.loads(d) for e, d in evs if e == "event"] if st == 200 else []
        check(evs and evs[0][0] == "open" and streamed and streamed[0]["kind"] == "bfd" and streamed[0]["subject"] == "192.168.10.2",
              "WatchEvents opens at once and streams an event as it is written, nothing sent first", [e for e, _ in evs][:4])
    finally:
        admin.post(f"{R}/show", {"command": "mock bfd up 192.168.10.2"})
    st, evs = sse_until(admin, f"{R}/events/watch?kind=weather", lambda evs: any(e == "error" for e, _ in evs), timeout=10)
    err = [d for e, d in evs if e == "error"] if st == 200 else []
    check(err and "is not a kind" in err[0], "a watch with a kind the box does not record ends with its refusal", evs)
    chk, st, b = commit_lines(admin, R, [(["system", "logging"], ["host 192.0.2.60", "host 192.0.2.61 protocol tcp severity warning"])], "e2e: remote syslog")
    check(st == 200, "two remote syslog destinations are committed at system > logging", b)
    try:
        st, sy = admin.get(f"{R}/system")
        by = {(d.get("destination") or {}).get("address"): d for d in sy.get("logging", [])}
        u, t = by.get("192.0.2.60", {}), by.get("192.0.2.61", {})
        check(u.get("known") and u.get("state") == "sending" and u["destination"]["port"] == 514 and u["sent"] > 0 and u.get("last_sent")
              and t.get("state") == "not reached" and t.get("error") and t["destination"]["port"] == 601 and t["destination"]["severity"] == "warning"
              and sy.get("logging_text"), "GetSystem says how each destination goes: sending, or not reached and why; the ports are the protocols'", sy.get("logging"))
    finally:
        commit_lines(admin, R, [(["system", "logging"], ["no host 192.0.2.60", "no host 192.0.2.61"])], "e2e: undo remote syslog")
    st, sy = admin.get(f"{R}/system")
    check(st == 200 and not sy.get("logging"), "and with none, nothing is sent anywhere", sy.get("logging"))
    st, sy = admin.get(f"{R}/system")
    check(st == 200 and sy.get("control_plane_start_cause") == "boot", "GetSystem says why the routing daemons last started", sy.get("control_plane_start_cause"))
    for cause, restarted in [("unexpected", True), ("operator", True), ("boot", False)]:
        st, b = admin.post(f"{R}/show", {"command": f"mock dataplane-start {cause}"})
        st, sy = admin.get(f"{R}/system")
        check(sy.get("dataplane_start_cause") == cause and sy.get("dataplane_restarted") == restarted,
              f"mock: a dataplane start for {cause} reads as dataplane_start_cause {cause}", {k: sy.get(k) for k in ("dataplane_start_cause", "dataplane_restarted")})
    # 0.152.11 (#95): a card Linux holds is recorded from the host; a flap between two readings too.
    st, b = admin.get(f"{R}/events?kind=link&last=0")
    links = [(e["source"], e["subject"], e.get("reason", "")) for e in b.get("events", [])]
    check(("host", "eno1", "down") in links and ("dataplane", "wan0", "flap") in links
          and any("(held by Linux)" in e["text"] for e in b["events"]),
          "link events of a card Linux holds come from the host, and a flap is recorded, under kind link", links)
    st, b = admin.get(f"{R}/events?source=dataplane&last=2")
    causes = [e["cause"] for e in b["events"] if e["kind"] == "start"]
    check(causes[-2:] == ["unexpected", "operator"] and b["events"][-2]["severity"] == "warning",
          "each start is in the log with its cause, an unexpected one a warning", causes)


def edit_words_checks(admin, R, router_id):
    """`replace pattern` and `rename` (Prisma 0.151.13, #74), on the mock that reports 0.151.13."""
    s = next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
    check((s.get("version") or {}).get("release", "").startswith("0.163.4"), "the main mock reports 0.163.4 (replace and rename since 0.151.13)", s.get("version"))
    st, c = admin.post(f"{R}/config/candidates")
    C = f"{R}/config/candidates/{c['candidate_id']}"
    try:
        st, b = admin.post(f"{C}/edit", {"path": [], "lines": ["ip prefix-list E2E-RN seq 10 permit 100.81.0.0/22"]})
        st, b = admin.post(f"{C}/edit", {"path": ["nat", "cgnat", "pool E2E-RN"],
                                         "lines": ["prefix-list-inside E2E-RN", "prefix-outside 198.51.100.112/28", "block-size 512"]})
        check(st == 200, "a pool on a list in the candidate", b)
        at = ["nat", "cgnat", "pool E2E-RN"]
        st, b = admin.post(f"{C}/edit", {"path": at, "lines": ['replace pattern "block-size 512" with "block-size 1024" | compare']})
        st2, t = admin.get(C)
        check(st == 200 and "+ block-size 1024" in b["output"] and "block-size 512" in t["text"],
              "replace with | compare answers the difference and stages nothing", b)
        st, b = admin.post(f"{C}/edit", {"path": at, "lines": ['replace pattern "block-size (\\d+)" with "block-size 2\\1"']})
        st2, t = admin.get(C)
        check(st == 200 and "block-size 2512" in t["text"], "replace stages it, a group in the replacement", (b, t["text"][-400:]))
        st, b = admin.post(f"{C}/edit", {"path": [], "lines": ["rename ip prefix-list E2E-RN to E2E-RN2"]})
        st2, t = admin.get(C)
        check(st == 200 and "ip prefix-list E2E-RN2 seq 10" in t["text"] and "prefix-list-inside E2E-RN2" in t["text"],
              "rename renames the list and the pool's reference to it", b)
        st, b = admin.post(f"{C}/edit", {"path": at, "lines": ['replace pattern "x*" with "y"']})
        check(st >= 400 and "empty string" in errmsg(b), "a pattern that matches an empty string is refused, in the box's words", b)
        st, b = admin.post(f"{C}/edit", {"path": [], "lines": [f"rename nat cgnat pool E2E-RN to {'RFC6598'}"]})
        check(st >= 400 and "exists" in errmsg(b), "a rename to a name taken is refused", b)
    finally:
        admin.delete(C)


def pool_list_checks(admin, R):
    """A CGNAT pool's sides as prefix-lists (Prisma 0.151.12, #73), on the mock."""
    lists = ['ip prefix-list E2E-SUBS seq 5 deny 100.80.1.0/24 description "management"', "ip prefix-list E2E-SUBS seq 10 permit 100.80.0.0/22",
             "ip prefix-list E2E-PUB seq 10 permit 198.51.100.64/28"]
    pool = ["nat", "cgnat", "pool E2E-LISTS"]
    st, g = admin.get(f"{R}/config/grammar")
    pm = next((m for m in g["modes"] if m["key"] == "nat > cgnat > pool <name>"), None)
    check(pm and any(s["syntax"].startswith("prefix-list-inside") for gr in pm["groups"] for s in gr["statements"]),
          "the grammar has prefix-list-inside under a CGNAT pool", None)
    chk, st, b = commit_lines(admin, R, [([], lists), (pool, ["prefix-list-inside E2E-SUBS", "prefix-list-outside E2E-PUB", "block-size 512"])], "e2e: pool on lists")
    check(st == 200, "a pool given by an inside and an outside prefix-list commits", b)
    try:
        st, ps = admin.get(f"{R}/pools")
        p = next((x for x in ps["pools"] if x["name"] == "E2E-LISTS"), {})
        check(p.get("prefix_list_inside") == "E2E-SUBS" and p.get("prefix_list_outside") == "E2E-PUB"
              and p.get("prefixes_inside") == ["100.80.0.0/24", "100.80.2.0/23"] and p.get("untranslated") == ["100.80.1.0/24"]
              and p.get("prefixes_outside") == ["198.51.100.64/28"] and p.get("capacity", 0) > 0,
              "ListPools names the lists and what they resolve to: permits less denies, the denied source untranslated", p)
        st, t = admin.get(f"{R}/config/typed?areas=pools")
        tp = next((x for x in t["pools"] if x["name"] == "E2E-LISTS"), {})
        check(tp.get("prefix_list_inside") == "E2E-SUBS" and tp.get("prefix_list_outside") == "E2E-PUB" and not tp.get("prefix_inside"),
              "GetConfig reads the pool's sides as lists, no typed prefixes", tp)
        st, tree = admin.get(f"{R}/config/tree")
        lines = {l["text"]: l for i in tree["instances"] for l in i["lines"]}
        check(all(lines.get(x, {}).get("statement") for x in lists + ["prefix-list-inside E2E-SUBS"]),
              "each list entry, its description included, and the pool's list line match a statement",
              [x for x in lists + ["prefix-list-inside E2E-SUBS"] if not lines.get(x, {}).get("statement")])
        chk, st, b = commit_lines(admin, R, [(pool, ["prefix-inside 10.0.0.0/8"])], "e2e: both ways")
        check(st == 409 and "prefix-inside and prefix-list-inside both given" in errmsg(b) and not chk["passed"],
              "a side given both ways is refused at the check and the commit, naming the pool and the side", b)
        chk, st, b = commit_lines(admin, R, [(pool, ["prefix-list-outside E2E-NONE"])], "e2e: no such list")
        check(st == 409 and "'E2E-NONE' does not exist" in errmsg(b), "a list that does not exist is refused at commit", b)
        chk, st, b = commit_lines(admin, R, [([], ["ip prefix-list E2E-PUB seq 10 permit 198.51.100.80/28"])], "e2e: the list moves", acknowledge_remap=True)
        check(st == 200 and any("E2E-LISTS" in r for r in chk.get("remap", [])), "a change to a list re-maps the pools using it (the remap gate)", chk)
    finally:
        commit_lines(admin, R, [(["nat", "cgnat"], ["no pool E2E-LISTS"]), ([], ["no ip prefix-list E2E-SUBS", "no ip prefix-list E2E-PUB"])],
                     "e2e: undo pool on lists", acknowledge_remap=True)


def cgnat_forms_checks(admin, R):
    """CGNAT forms (#41): a pool created, changed and removed; a collector set, reflected by GetLogging, disabled."""
    revisions = lambda: len(admin.get(f"{R}/config/revisions")[1]["revisions"])
    before = revisions()
    try:
        pools = lambda: [p["name"] for p in admin.get(f"{R}/pools")[1]["pools"]]
        tcp = lambda: admin.get(f"{R}/logging")[1]["streams"][1]
        pool = ["nat", "cgnat", "pool E2E41"]
        chk, st, b = commit_lines(admin, R, [
            (pool, ["prefix-inside 10.41.0.0/16", "prefix-outside 198.51.100.0/28", "block-size 512", "max-blocks 4", "alg sip off"]),
            (["nat", "cgnat"], ["logging tcp 192.0.2.61 port 4740"]),
        ], "e2e: new pool and collector")
        check(st == 200 and not chk["remap"], "a new pool and an IPFIX collector commit without a gate", [chk, b])
        check(pools() == ["RFC6598", "E2E41"], "ListPools reports the new pool", pools())
        t = tcp()
        check(t["kind"] == "ipfix-tcp" and t["configured"] and t["collector"] == "192.0.2.61:4740",
              "GetLogging reflects the collector the configuration set", t)
        st, tree = admin.get(f"{R}/config/tree")
        inst = next((i for i in tree["instances"] if i["path"] == pool), None)
        check(inst and all(l["statement"] for l in inst["lines"]), "the new pool reads back as its statements", inst)

        chk, st, b = commit_lines(admin, R, [(pool, ["block-size 1024"])], "e2e: block size")
        check(st == 409 and any("E2E41" in x for x in chk["remap"]), "a new block size on the pool needs the remap acknowledged", [chk, b])
        chk, st, b = commit_lines(admin, R, [(pool, ["block-size 1024", "no prefix-outside 198.51.100.0/28", "prefix-outside 198.51.100.16/28"])],
                                  "e2e: block size", acknowledge_remap=True)
        check(st == 200, "acknowledged, the block size and prefixes change", b)
        p = next(x for x in admin.get(f"{R}/pools")[1]["pools"] if x["name"] == "E2E41")
        check(p["block_size"] == 1024 and p["prefixes_outside"] == ["198.51.100.16/28"], "the pool reports its new block size and prefix", p)

        chk, st, b = commit_lines(admin, R, [(["nat", "cgnat"], ["no pool E2E41", "logging tcp disable"])], "e2e: remove", acknowledge_remap=True)
        check(st == 200 and any("E2E41" in x for x in chk["remap"]), "removing the pool is gated as a remap and commits once acknowledged", [chk, b])
        check(pools() == ["RFC6598"], "the pool is gone", pools())
        check(not tcp()["configured"], "a disabled collector reads not configured", tcp())
    finally:
        # Back to the configuration before these commits, even when a check failed.
        made = revisions() - before
        if made:
            st, c = admin.post(f"{R}/config/candidates", {"from_revision": made})
            admin.post(f"{R}/config/candidates/{c['candidate_id']}/commit", {"comment": "e2e: undo CGNAT forms", "acknowledge_remap": True})
    st, running = admin.get(f"{R}/config/running")
    check(st == 200 and "logging tcp" not in running["text"] and "E2E41" not in running["text"], "configuration back to before the CGNAT checks", running)


def route_key(r):
    return (r["vrf"], r["prefix"], r["protocol"], r["distance"])


def route_checks(admin, R):
    """Typed route table (RouteService, #27) on the mock: paging, filters, summary."""
    st, summary = admin.get(R + "/routes/summary")
    counts = (summary or {}).get("counts", [])
    rib = {(c["vrf"], c["family"], c["protocol"]): c["rib"] for c in counts}
    check(st == 200 and {v for v, _, _ in rib} == {"default", "red"} and {f for _, f, _ in rib} == {4, 6}
          and {"bgp", "connected", "static", "ospf"} <= {p for _, _, p in rib},
          "GetRouteSummary counts per VRF, family and protocol", summary)
    check(all(0 <= c["fib"] <= c["rib"] for c in counts) and any(c["fib"] < c["rib"] for c in counts),
          "summary keeps RIB and FIB apart", counts)
    expected = sum(rib.values())

    st, first = admin.get(R + "/routes?page_size=5000")
    check(st == 200 and len(first["routes"]) == 5000 and first["next_page_token"] and first["snapshot_at"],
          "ListRoutes answers one page of 5000 with a next-page token", {k: first[k] for k in first if k != "routes"} if first else first)
    check(not first["total_known"], "the first page does not claim a total it has not read yet")
    seen, token, pages, last = [route_key(r) for r in first["routes"]], first["next_page_token"], 1, first
    while token:
        # page_size is per call, not part of the snapshot.
        st, last = admin.get(f"{R}/routes?page_size=5000&page_token={token}")
        check(st == 200 and last["snapshot_at"] == first["snapshot_at"], f"page {pages + 1} continues the same snapshot", last and {k: last[k] for k in last if k != "routes"})
        seen += [route_key(r) for r in last["routes"]]
        token, pages = last["next_page_token"], pages + 1
    check(pages >= 3 and last["total_known"] and last["total"] == len(seen) == expected,
          f"paging through {pages} pages reads the whole table once ({len(seen)} routes, as the summary counts)",
          {"pages": pages, "seen": len(seen), "total": last["total"], "summary": expected})
    check(len(set(seen)) == len(seen), "no route is paged twice")

    st, b = admin.get(R + "/routes?page_size=9000")
    check(st == 200 and len(b["routes"]) == 5000, "page_size is capped at 5000", len((b or {}).get("routes", [])))

    st, b = admin.get(R + "/routes?vrf=red&family=6&protocol=bgp&page_size=5000")
    check(st == 200 and b["routes"] and all((r["vrf"], r["family"], r["protocol"]) == ("red", 6, "bgp") for r in b["routes"])
          and len(b["routes"]) == rib[("red", 6, "bgp")], "filter by VRF, family and protocol matches the summary", b and len(b["routes"]))
    net = ipaddress.ip_network("23.0.0.0/16")
    st, b = admin.get(R + "/routes?prefix=23.0.0.0/16&page_size=5000")
    inside = (b or {}).get("routes", [])
    check(st == 200 and inside and all(ipaddress.ip_network(r["prefix"]).subnet_of(net) for r in inside),
          f"prefix filter lists the prefix and what is inside it ({len(inside)} routes)", b)
    st, b = admin.get(R + "/routes?prefix=23.0.0.0/16&selected=true&page_size=5000")
    sel = (b or {}).get("routes", [])
    check(st == 200 and sel and all(r["selected"] for r in sel) and len(sel) < len(inside),
          "selected-only drops the routes FRR did not select", [len(sel), len(inside)])

    st, b = admin.get(R + "/routes?family=5")
    check(st == 422, "an unknown family is refused", b)
    st, b = admin.get(R + "/routes?vrf=nope")
    check(st == 404, "an unknown VRF answers NOT_FOUND, as Prisma 0.149.4 does", b)
    st, b = admin.get(R + "/routes?page_token=999999.0")
    check(st == 409 and b["error"]["code"] == "router_refused", "a token of a dropped snapshot answers 409", b)
    st, _ = Client(admin.base).get(R + "/routes")
    check(st == 401, "the route table requires a session")


def lab(admin, args):
    """Real Prisma: read calls only. No candidate, commit or console."""
    st, b = tls_test(admin, args.lab, args.lab_profile, args.server_name)
    check(st == 200 and b.get("release"), f"mTLS with the real Prisma ({b.get('release') if st == 200 else '?'}), account {b.get('account') if st == 200 else '?'}", b)
    a = b.get("access") or {}
    check(a.get("role"), f"WhoAmI on the real Prisma: {a.get('account')} is {a.get('role')} (configure: {a.get('can_configure')}, CGNAT: {a.get('can_configure_cgnat')})", b)
    name = f"e2e-lab-{uuid.uuid4().hex[:6]}"
    registered_at = time.time()
    st, r = admin.post("/routers", {"name": name, "api_url": args.lab, "tls_profile": args.lab_profile, "tls_server_name": args.server_name})
    check(st == 201, "temporary registration of the real Prisma", r)
    R = f"/routers/{r['id']}"
    try:
        st_lab = wait_for(
            lambda: (lambda s: (bool(s) and s[0]["online"], s))([x for x in admin.get("/routers/status")[1] if x["id"] == r["id"]]),
            "real Prisma online in the fleet status",
        )[0]
        check(st_lab.get("health") == "serving", f"health check of the real Prisma: {st_lab.get('health')}", st_lab)
        # #120: the ping, where the path lets ICMP through; the API's round trip beside it.
        check(st_lab.get("api_round_trip_ms") is not None,
              f"the real Prisma's ping: {st_lab.get('latency_ms') if st_lab.get('latency_ms') is not None else 'no answer to ICMP'} ms; its API answers in {st_lab.get('api_round_trip_ms')} ms", st_lab)
        st, lg = admin.get(R + "/logging")
        if st == 501:
            check(True, "GetLogging not on this box (before 0.149.15)")
        else:
            check(st == 200 and [s["kind"] for s in lg["streams"]] == ["syslog", "ipfix-tcp", "ipfix-udp"],
                  f"GetLogging of the real Prisma ({sum(s['configured'] for s in lg['streams'])} of 3 streams configured, log export {st_lab.get('log_export')})", lg)
        # Prisma 0.152.4 (#82): read only, where management lives.
        st, sy = admin.get(R + "/system")
        if (sy or {}).get("management"):
            mg = sy["management"]
            check(True, f"the real Prisma's management: vrf '{mg.get('vrf')}' table {mg.get('table')}, in effect {mg.get('in_effect')}, interfaces {mg.get('interfaces')}", sy.get("management_text", "")[:200])
        # Prisma 0.152.2 (#79): read only, where the record is sent and a few seconds of its stream.
        st, sy = admin.get(R + "/system")
        if "logging" in (sy or {}):
            check(True, f"the real Prisma's remote syslog: {[((d.get('destination') or {}).get('address'), d.get('state')) for d in sy['logging']]}", sy.get("logging_text", "")[:200])
            st, evs = sse_until(admin, R + "/events/watch?since=10m", lambda evs: False, timeout=4)
            check(st == 200 and evs and evs[0][0] == "open", f"the real Prisma's stream opens: {sum(1 for e, _ in evs if e == 'event')} events in 4 s", [e for e, _ in evs][:3])
        # Prisma 0.151.15 (#76): read only, the transceivers.
        st, tr = admin.get(R + "/transceivers")
        if st == 501:
            check(True, "ListTransceivers not on this box (before 0.151.15)")
        else:
            check(st == 200 and isinstance(tr.get("transceivers"), list),
                  f"the real Prisma's transceivers: {[(t['name'], t['status']) for t in tr.get('transceivers', [])]}", tr.get("text", "")[:200])
        # Prisma 0.158.10 (#115): read only, each interface's drops by reason.
        st, dr = admin.get(R + "/interfaces/drops")
        if st == 501:
            check(True, "GetInterfaceDrops not on this box (before 0.158.10)")
        else:
            check(st == 200 and isinstance(dr.get("interfaces"), list),
                  f"the real Prisma's interface drops: {[(i['name'], i['own_drops'], i['unexplained']) for i in dr.get('interfaces', [])]}", dr.get("text", "")[:200])
        # Prisma 0.158.11 (#116): read only, the headroom over a 1 s window.
        st, ld = admin.get(R + "/system/load?seconds=1")
        if st == 501:
            check(True, "GetSystemLoad not on this box (before 0.158.11)")
        else:
            check(st == 200 and isinstance(ld.get("workers"), list),
                  f"the real Prisma's load: busiest worker {ld.get('busiest_worker')} at {ld.get('busiest_busy_ratio')}, floor {ld.get('headroom_floor_pps') if ld.get('headroom_known') else 'unknown'}", ld.get("text", "")[:200])
        # #118: read only, everything about a BGP session (show bgp neighbor).
        nbs = (admin.get(R + "/bgp")[1] or {}).get("neighbors") or []
        if nbs:
            st, nd = admin.get(R + f"/bgp/neighbor?peer={nbs[0]['peer']}")
            d = (nd or {}).get("detail") or {}
            check(st == 200 and d.get("state") == nbs[0]["state"] and d.get("remote_as") == nbs[0]["remote_as"] and d.get("messages"),
                  f"the real Prisma's BGP session in fields: {d.get('state')} {d.get('state_for')}, {len(d.get('messages', []))} message kinds, {len(d.get('capabilities', []))} capabilities, families {[x['name'] for x in d.get('families', [])]}", nd.get("detail_error") if nd else nd)
        else:
            check(True, "the real Prisma has no BGP session to detail")
        # Prisma 0.159.0 (#117): read only, what the box will do by itself.
        st, sc = admin.get(R + "/schedule")
        if st == 501:
            check(True, "GetSchedule not on this box (before 0.159.0)")
        else:
            check(st == 200 and "commit" in sc, f"the real Prisma's schedule: commit {sc['commit'].get('scheduled')}, reboot {sc['reboot'].get('scheduled')}", sc.get("text", "")[:200])
        # Prisma 0.151.14 (#75): read only, the box's log and the start causes.
        st, ev = admin.get(R + "/events?last=20")
        if st == 501:
            check(True, "ListEvents not on this box (before 0.151.14)")
        else:
            check(st == 200 and isinstance(ev.get("events"), list), f"the real Prisma's log: {len(ev.get('events', []))} events", ev.get("text", "")[:200])
            # Phase 2 (0.152.0, #78): by kind, where the box records it.
            st, lk = admin.get(R + "/events?kind=link&last=5")
            if st == 422:
                check(True, "the real Prisma has no kind filter (before 0.152.0)")
            else:
                check(st == 200 and all(e["kind"] == "link" for e in lk.get("events", [])),
                      f"the real Prisma's link events: {[(e.get('subject'), e.get('reason')) for e in lk.get('events', [])]}", lk.get("text", "")[:200])
            st, sy = admin.get(R + "/system")
            check(st == 200, f"the real Prisma's start causes: dataplane '{sy.get('dataplane_start_cause')}', routing '{sy.get('control_plane_start_cause')}'", None)
        # Prisma 0.151.5 (#70): read only, the health and the screen.
        if st_lab.get("configuration"):
            st, pc = admin.get(R + "/screens/pending-configuration")
            check(st == 200 and (pc.get("pending") or False) == (st_lab["configuration"] == "not-serving"),
                  f"the real Prisma's pending configuration: {st_lab['configuration']}, {len((pc or {}).get('left_out') or [])} statements left out", pc)
        else:
            check(True, "prisma.v1.Configuration not in this box's health (before 0.151.5)")
        check(st_lab["version"]["hostname"] and st_lab["system"]["hostname"], f"real Prisma hostname filled in ({st_lab['version']['hostname']})", st_lab)
        for path, key in [("/interfaces", "interfaces"), ("/pools", "pools"), ("/bgp", "neighbors")]:
            st, b = admin.get(R + path)
            check(st == 200 and key in b, f"GET {path} answers", b)
        st, b = admin.get(R + "/interfaces")
        check(not any(i["name"].startswith("tap") for i in b["interfaces"]), "linux_cp tap* interfaces hidden")
        st, b = admin.get(R + "/config/running")
        check(st == 200 and "interface " in b["text"], "GetRunning from the real Prisma")
        st, g = admin.get(R + "/config/grammar")
        check(st == 200 and g["source"], f"the real Prisma's grammar source: {g['source']}", g.get("source"))
        st, t = admin.get(R + "/config/tree")
        lines = [l for i in (t or {}).get("instances", []) for l in i["lines"]]
        if g["source"].startswith("box"):
            # With the box's own grammar every operator line is a statement; only the box's lines stay read only (#45).
            mine = [l for l in lines if not l.get("owned")]
            check(all(l["statement"] for l in mine),
                  f"every operator line of the real Prisma matches its GetSchema ({len(mine)} lines, {len(lines) - len(mine)} box-owned)",
                  [l["text"] for l in mine if not l["statement"]])
        known = sum(1 for l in lines if l["statement"])
        check(st == 200 and lines and known / len(lines) >= 0.8,
              f"the real configuration reads as a structure: {known} of {len(lines)} lines match the grammar",
              [l["text"] for l in lines if not l["statement"]])
        lab_typed_checks(admin, R)
        # Third-party SFP+ modules (0.151.2, #69): read only.
        st, s = admin.get(f"{R}/system")
        if "unsupported_sfp_configured" in (s or {}) and s.get("hardware_text"):
            check(True, f"the real Prisma's SFP+ setting: configured {s['unsupported_sfp_configured']}, booted {s.get('unsupported_sfp_booted')} (known {s.get('unsupported_sfp_booted_known')})")
        else:
            check(True, "no SFP+ setting: a box before 0.151.2")
        # BFD as fields (0.150.12, #67): read only.
        st, b = admin.get(f"{R}/config/typed?areas=bfd")
        if st == 200:
            check(True, f"the real Prisma's BFD configuration as fields: {len(b.get('bfd_peers', []))} sessions, {len(b.get('bfd_profiles', []))} profiles")
        else:
            check(st in (422, 501), f"no typed BFD configuration: a box before 0.150.12 ({st})", b)
        # The BNG's configuration as fields (0.155.7, #99): read only; a secret is never read.
        st, b = admin.get(f"{R}/config/typed?areas=pppoe,aaa")
        if st == 200:
            secrets = [u.get("password") for u in (b.get("pppoe") or {}).get("local_users", [])]
            radius = (b.get("aaa") or {}).get("radius") or {}
            secrets += [x.get("secret") for x in radius.get("servers", []) + radius.get("dynamic_authorization_clients", [])]
            check(not any(secrets), f"the real Prisma's pppoe and aaa blocks as fields, no secret read (pppoe configured {(b.get('pppoe') or {}).get('configured')}, "
                                    f"{len(radius.get('servers', []))} RADIUS servers)")
        else:
            check(st == 501, f"no typed pppoe and aaa: a box before 0.155.7 ({st})", b)
        # Tunnels (0.156.10, #101): read only; a private key is never read.
        st, b = admin.get(f"{R}/tunnels")
        if st == 200:
            st2, t = admin.get(f"{R}/config/typed?areas=tunnels")
            check(st2 == 200 and "private_key\"" not in json.dumps(t), f"the real Prisma's tunnels: {len(b.get('tunnels', []))} in the dataplane, no key read", t)
        else:
            check(st == 501, f"no tunnels: a box before 0.156.10 ({st})", b)
        # BFD (0.150.10, #66): the list and a short watch, reads only.
        st, b = admin.get(f"{R}/screens/bfd-sessions")
        if st == 501:
            check(True, "no typed BFD: a box before 0.150.10")
        else:
            check(st == 200 and b.get("answered") is not None, f"the real Prisma's BFD sessions: {len(b.get('sessions', []))} (answered {b.get('answered')})", b)
            st, evs = sse_until(admin, f"{R}/bfd/watch", lambda evs: len(evs) > 1, timeout=6)
            check(st == 200 and evs and evs[0][0] == "open" and not any(e == "error" for e, _ in evs),
                  f"a short BFD watch on the real Prisma opens at once: {[json.loads(d)['kind'] for e, d in evs if e == 'bfd'][:5]}", evs)
        # The 0.150.6 screens and SNMP files (#64): reads only; no probe from a real box.
        st, b = admin.get(f"{R}/screens/hardware")
        if st == 501:
            check(True, "no 0.150.6 screens: a box before 0.150.6")
        else:
            for name in ("ospf-interfaces", "isis-interfaces", "hardware", "routing-logging"):
                st, b = admin.get(f"{R}/screens/{name}")
                check(st == 200 and b.get("text") is not None, f"the real Prisma's {name} screen ({st})", b if st != 200 else None)
            for kind in ("mib", "zabbix"):
                req = urllib.request.Request(admin.base + "/api" + f"{R}/snmp-file?kind={kind}")
                try:
                    with admin.opener.open(req, timeout=30) as r:
                        check(r.status == 200 and r.read(), f"the real Prisma's {kind} file: {r.headers.get('Content-Disposition')}")
                except urllib.error.HTTPError as e:
                    check(e.code in (409, 422) and errmsg(json.loads(e.read() or b"{}")), f"the real Prisma could not make its {kind} file, in its words ({e.code})")
        # The typed show cgnat screens (0.150.3, #63): reads only; no translation lookup.
        st, b = admin.get(f"{R}/cgnat/drops")
        if st == 501:
            check(True, "no typed show cgnat screens: a box before 0.150.3")
        else:
            for name in ("top", "drops", "memory", "blocks", "identity", "history", "algs", "forwards", "ha"):
                st, b = admin.get(f"{R}/cgnat/{name}")
                check(st == 200 and b.get("text") is not None, f"the real Prisma's {name} screen ({st})", b if st != 200 else None)
        # The BNG's reads (0.155.7, #98): reads only; no history search (it names subscribers) and no clear.
        st, b = admin.get(f"{R}/pppoe/summary")
        if st == 501:
            check("0.155.7" in errmsg(b), "no typed PPPoE: a box before 0.155.7, said so", b)
        else:
            check(st == 200 and b.get("text") is not None, f"the real Prisma's PPPoE summary: configured {b.get('configured')}, control plane {b.get('control_plane') or '-'}", b)
            for path in ("sessions", "verify"):
                st, b = admin.get(f"{R}/pppoe/{path}")
                check(st == 200 and b.get("text") is not None, f"the real Prisma's PPPoE {path} ({st}){': ' + b.get('verdict', '') if path == 'verify' and st == 200 else ''}", b if st != 200 else None)
        # WatchLogging only reads the box's observation ring: a 3 s watch, read-only (#49).
        if st_lab.get("system_service"):
            check(True, f"WhoAmI can_operate on the real Prisma: {(st_lab.get('access') or {}).get('can_operate')} (#51)")
            # GetUpgradeStatus and an upgrade check change nothing on the box (#50).
            st, last = admin.get(f"{R}/system/upgrade")
            check(st in (200, 403), f"GetUpgradeStatus on the real Prisma ({st}): {last.get('phase') if st == 200 else errmsg(last)}", last)
            st, evs = sse(admin, f"{R}/system/upgrade", {"version": ""})
            if st == 200:
                prog = [json.loads(d) for e, d in evs if e == "progress"]
                check(prog and prog[0]["phase"] in ("CHECKED", "FAILED"), f"an upgrade check on the real Prisma: {[(p['phase'], p['newest'] or p['message']) for p in prog]}", evs)
            else:
                check(st == 403 and errmsg(evs), f"the real Prisma refuses the upgrade check to prisma-web, in its words: {errmsg(evs)}", evs)
            st, evs = sse(admin, f"{R}/logging/watch?seconds=3")
            if st == 200:
                kinds = [json.loads(d)["kind"] for e, d in evs if e == "log"]
                check(kinds[:1] == ["STARTED"] and evs[-1][0] == "end", f"a 3 s live log watch on the real Prisma: {kinds[:6]}", evs[-3:])
            else:
                check(st in (403, 502, 409, 422) and errmsg(evs), f"the real Prisma refuses the live log with its words ({st}): {errmsg(evs)}", evs)
        else:
            check(True, "no SystemService health: a box before 0.149.25, no clears or live log offered")
        st, pol = admin.get(R + "/policies")
        st2, cnt = admin.get(R + "/policies/counters")
        check(st == 200 and st2 == 200, f"policies and counters of the real Prisma ({len(pol['policies'])} policies, {len(cnt['uses'])} uses)", [pol, cnt])
        st, b = admin.post(R + "/policies/test", {"policy": "E2E-NO-SUCH-POLICY", "prefix": "192.0.2.0/24"})
        check(st == 404, "TestPolicy of an unknown policy on the real Prisma answers NOT_FOUND", b)
        st, b = admin.get(R + "/routes?page_size=100")
        if st == 501:
            check(b["error"]["code"] == "router_unimplemented", "real Prisma without RouteService answers 501, the UI falls back to text", b)
        else:
            check(st == 200 and "routes" in b and b["snapshot_at"],
                  f"ListRoutes on the real Prisma ({len(b['routes'])} routes on the first page, total {b['total'] if b['total_known'] else 'not known yet'})", b)
            if b["next_page_token"]:
                st, b2 = admin.get(f"{R}/routes?page_size=100&page_token={b['next_page_token']}")
                check(st == 200 and b2["snapshot_at"] == b["snapshot_at"], f"second page of the real Prisma's snapshot ({len(b2['routes'])} routes)", b2)
            st, s_ = admin.get(R + "/routes/summary")
            check(st == 200 and "counts" in s_,
                  f"GetRouteSummary on the real Prisma ({sum(c['rib'] for c in s_['counts'])} routes in the RIB, {sum(c['fib'] for c in s_['counts'])} in the FIB)", s_)
        st, b = admin.get(R + "/system")
        check(st == 200 and b.get("boot_time") and b.get("last_boot_reason"),
              f"uptime breakdown of the real Prisma (last boot: {b.get('last_boot_reason')}, dataplane restarted: {b.get('dataplane_restarted')})", b)
        check(b.get("memory_total_bytes", 0) > 0 and len(b.get("worker_load") or []) == b.get("workers"),
              f"memory and worker load of the real Prisma ({b.get('memory_used_bytes', 0) >> 20} / {b.get('memory_total_bytes', 0) >> 20} MiB, "
              f"busy {', '.join(str(w['busy_ratio']) for w in b.get('worker_load') or [])})", b)
        # CPU topology and per-CPU usage (Prisma 0.152.9, #87).
        if b.get("cpu_topology"):
            t = b["cpu_topology"]
            check(t["logical_cpus"] == len(t["cpus"]) > 0 and t["sockets"] > 0 and t["physical_cores"] > 0,
                  f"CPU topology of the real Prisma ({t['model']}: {t['sockets']} sockets, {t['physical_cores']} cores, "
                  f"{t['threads_per_core']} threads per core, {t['numa_nodes']} NUMA nodes)", t)
            usage = b.get("cpu_usage") or []
            check(len(usage) == t["logical_cpus"] and b.get("cpu_usage_at"),
                  "and each CPU's usage (" + ", ".join(f"{u['cpu']}:{round(u['busy_percent'])}%{'p' if u['polling'] else ''}" for u in usage) + ")", b)
            st, h = admin.get(R + "/cpu-history?minutes=60")
            rows = (h or {}).get("samples", [])
            check(st == 200 and rows, f"an hour of per-CPU history from the real Prisma ({len(rows)} samples, "
                  f"{sum(1 for x in rows if x.get('cpus'))} with CPUs)", h)
        else:
            print("  -- the real Prisma reports no CPU topology (before 0.152.9)")
        # policy-options' lists and FRR's as fields (0.149.24, #89).
        st, t = admin.get(R + "/config/typed?areas=policy,frr_lists")
        if st == 501:
            print("  -- the real Prisma does not type the lists (before 0.149.24)")
        else:
            pol, frr = (t or {}).get("policy") or {}, (t or {}).get("frr_lists") or {}
            check(st == 200, f"the lists of the real Prisma: {len(pol.get('prefix_lists', []))} prefix-lists, {len(pol.get('communities', []))} communities "
                  f"in policy-options; {len(frr.get('prefix_lists', []))} FRR prefix-lists, {len(frr.get('bgp_lists', []))} BGP lists", t)
        st, b = admin.get(R + "/interfaces")
        check(all("speed_bps" in i for i in b["interfaces"]),
              "interfaces of the real Prisma carry speed_bps (" + ", ".join(f"{i['name']}={i.get('speed_bps')}" for i in b["interfaces"]) + ")", b)
        wait_for(
            lambda: (lambda b: (b["live"] and len(b["samples"]) >= 2, b))(
                admin.get(f"{R}/metrics/traffic?interface={b_if}&minutes=5")[1]
            ),
            "live telemetry from the real Prisma",
            timeout=40,
        ) if (b_if := next((i["name"] for i in admin.get(R + "/interfaces")[1]["interfaces"] if i["link_up"]), None)) else check(False, "no interface with link to measure")
        uptime = admin.get(R + "/system")[1].get("uptime_seconds") or 0
        if uptime < 600:
            # GetHistory does not survive a reboot: a box just up has no past to give.
            check(True, f"history check skipped: the box booted {uptime} s ago")
        else:
            check_backfill(admin, R, b_if, registered_at)
    finally:
        admin.delete(R)


def lab_typed_checks(admin, R):
    """Read-only typed reads of a real box (#46): GetConfig where it answers, the line fallback where it does not.
    No candidate is opened: SetConfig and DeleteConfig are never called on a real box."""
    st, t = admin.get(f"{R}/config/typed")
    if st == 501:
        check(t["error"]["code"] == "router_unimplemented", "real Prisma without GetConfig (before 0.149.20): 501, the forms keep the lines", t)
        return
    check(st == 200 and t["source"] == "running" and t["revision"], f"GetConfig on the real Prisma: revision {t.get('revision')}", t.get("revision"))
    st, run = admin.get(f"{R}/config/running")
    text = run["text"]
    names = [i["name"] for i in t["interfaces"]]
    check(names and all(f"interface {n}" in text for n in names), f"typed interfaces are the running configuration's ({', '.join(names)})", names)
    check([c["transport"] for c in t["logging"]["collectors"]] == ["udp", "tcp", "syslog"],
          f"typed log collectors: the three, in order ({sum(c['configured'] for c in t['logging']['collectors'])} configured)", t["logging"])
    check(all(f"pool {p['name']}" in text for p in t["pools"]), f"typed pools are the running configuration's ({len(t['pools'])})", [p["name"] for p in t["pools"]])
    st, rt = admin.get(f"{R}/config/typed?areas=static,bgp,ospf,ospf6,isis,interface_routing")
    if st == 501:
        check(rt["error"]["code"] == "router_unimplemented", "real Prisma without the typed routing areas (before 0.149.22): 501, the routing forms keep the lines", rt)
        return
    statics, bgp = rt["static_routes"], rt["bgp"]
    neighbors = [n for b in bgp for n in b["neighbors"]]
    check(st == 200, f"typed routing reads on the real Prisma: {len(statics)} static routes, {len(bgp)} BGP processes, {len(neighbors)} neighbors, "
          f"{len(rt['ospf'])}+{len(rt['ospf6'])} OSPF, {len(rt['isis'])} IS-IS, {len(rt['interface_routing'])} interfaces with IGP settings", None)
    check(all(r["prefix"] in text for r in statics if not r["vrf"]), "each top-level static route is in the running configuration", [r["line"] for r in statics])
    check(all(f"router bgp {b['asn']}" in text for b in bgp), "each router bgp is in the running configuration", [b["asn"] for b in bgp])
    check(all(f"neighbor {n['address']} " in text for n in neighbors), "each typed neighbor is in the running configuration", [n["address"] for n in neighbors])
    # A password is never read: no field carries one, whatever password_set says.
    secrets = [l for l in text.splitlines() if " password " in l and "<set, not shown>" not in l and "neighbor" in l]
    flat = json.dumps(rt)
    check(all(l.split(" password ", 1)[1].strip() not in flat for l in secrets), f"no BGP password in the typed read ({sum(n['password_set'] for n in neighbors)} set)")
    others = sum(len(b["other"]) + sum(len(f["other"]) for f in b["families"]) for b in bgp)
    check(True, f"read-only `other` statements kept per block: {others} in BGP")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("E2E_BASE", "http://[::1]"))
    ap.add_argument("--mock", default=os.environ.get("E2E_MOCK_URL", "http://prisma-mock:50051"))
    ap.add_argument("--tls-mock", default="https://prisma-mock-2:50051", help="mock with mTLS")
    ap.add_argument("--lines-mock", default="http://prisma-mock-lines:50051", help="mock without the typed configuration (MOCK_NO_TYPED)")
    ap.add_argument("--lab", help="real Prisma; runs only the read checks")
    ap.add_argument("--lab-profile", default="host/prisma-api")
    ap.add_argument("--server-name", default="prisma-api")
    args = ap.parse_args()
    user, password = os.environ.get("E2E_USER"), os.environ.get("E2E_PASSWORD")
    if not user or not password:
        sys.exit("set E2E_USER and E2E_PASSWORD (an administrator)")

    admin = Client(args.base)
    st, _ = admin.post("/auth/login", {"username": user, "password": password})
    check(st == 200, f"administrator login at {args.base}")

    if args.lab:
        lab(admin, args)
        print(f"\n{PASSED} checks passed (real Prisma, read-only)")
        return

    tls_checks(admin, args)
    access_checks(admin, args)
    sso_checks(admin, args)
    content_checks(admin, args)
    self_update_checks(admin, args, password)

    suffix = uuid.uuid4().hex[:6]
    router_id = op_id = None
    try:
        # --- registration -----------------------------------------------------
        st, b = admin.post("/routers/test", {"api_url": "http://2001:db8::1:50051"})
        check(st == 422 and "brackets" in b["error"]["message"], "IPv6 without brackets is refused", b)
        st, b = admin.post("/routers/test", {"api_url": args.mock})
        check(st == 200 and b.get("release"), "connection test returns GetVersion", b)

        registered_at = time.time()
        st, b = admin.post("/routers", {"name": f"e2e-{suffix}", "api_url": args.mock})
        check(st == 201, "test router registered", b)
        router_id = b["id"]
        R = f"/routers/{router_id}"

        fleet = wait_for(
            lambda: (lambda s: (bool(s) and s[0]["online"], s))(
                [r for r in admin.get("/routers/status")[1] if r["id"] == router_id]
            ),
            "router shows online in the fleet status",
        )
        f = fleet[0]
        check(f["version"] and f["system"] and f["sessions"] is not None, "status carries GetVersion, GetSystem and GetSessionsSummary", f)
        health_checks(admin, router_id)
        config_model_checks(admin, R)
        routing_form_checks(admin, R)
        interface_form_checks(admin, R)
        mpls_checks(admin, R)
        typed_form_checks(admin, R)
        clear_checks(admin, R, router_id)
        log_watch_checks(admin, R, router_id)
        cgnat_screen_checks(admin, R, router_id)
        capture_checks(admin, args, R, router_id)
        content_traffic_checks(admin, args, R, router_id)
        bng_checks(admin, R, router_id)
        bng_config_checks(admin, R)
        secret_text_checks(admin, R)
        tunnel_checks(admin, R)
        ipsec_checks(admin, R, router_id)
        wan_checks(admin, R)
        quality_checks(admin, R)
        steering_checks(admin, R)
        pppoe_client_checks(admin, R)
        sdwan_checks(admin, args, router_id)
        screen_checks(admin, R, router_id)
        sfp_checks(admin, R)
        bfd_checks(admin, R)
        pending_configuration_checks(admin, R, router_id)
        next_hop_checks(admin, R)
        pool_list_checks(admin, R)
        edit_words_checks(admin, R, router_id)
        box_log_checks(admin, R)
        transceiver_checks(admin, R)
        interface_drops_checks(admin, R)
        system_load_checks(admin, R)
        schedule_checks(admin, R, router_id)
        bgp_detail_checks(admin, R)
        management_checks(admin, R)
        commit_deadline_checks(admin, R)
        line_fallback_checks(admin, args)
        st, lg = admin.get(f"{R}/logging")
        check(st == 200 and len(lg["streams"]) == 3 and not any(s["configured"] for s in lg["streams"]),
              "a box with no log export lists three unconfigured streams", lg)

        # --- telemetry ---------------------------------------------------------
        series = wait_for(
            lambda: (lambda b: (b["live"] and len(b["samples"]) >= 2, b))(
                admin.get(f"{R}/metrics/traffic?interface=wan0&minutes=5")[1]
            ),
            "live telemetry with at least 2 computed rates for wan0",
            timeout=40,
        )
        check(all(s["rx_bps"] >= 0 and s["tx_bps"] >= 0 for s in series["samples"]), "rates never negative")
        check_backfill(admin, R, "wan0", registered_at)
        long_history_checks(admin, R)

        # --- configuration flow ---------------------------------------------------
        st, running = admin.get(f"{R}/config/running")
        check(st == 200 and "interface lan0" in running["text"], "GetRunning returns the VTY text")

        st, revs0 = admin.get(f"{R}/config/revisions")
        n_revs0 = len(revs0["revisions"])

        st, c = admin.post(f"{R}/config/candidates")
        check(st == 200 and c["candidate_id"], "OpenCandidate", c)
        C = f"{R}/config/candidates/{c['candidate_id']}"

        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mtu 1000"]})
        items = (b or {}).get("error", {}).get("diagnostics", {}) or {}
        items = items.get("items", [])
        check(
            st == 422 and items and items[0]["line"] == "mtu 1000" and items[0]["path"] == ["interface lan0"],
            "VTY refusal arrives with path, line and message",
            b,
        )
        check(b["error"]["diagnostics"].get("reason") == "grammar", "the refusal carries its reason by name (Prisma 0.149.18)", b["error"]["diagnostics"])
        st, b = admin.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mtu 9000"]})
        check(st == 200, "edit accepted", b)
        st, b = admin.post(f"{C}/edit", {"path": ["nat", "cgnat", "pool RFC6598"], "lines": ["block-size 512"]})
        check(st == 200, "edit on the CGNAT pool", b)

        st, cmp = admin.get(f"{C}/compare")
        check(st == 200 and cmp["changed"] and "mtu 9000" in cmp["diff"], "Compare shows the diff", cmp)
        st, chk = admin.post(f"{C}/check")
        check(st == 200 and chk["passed"] and chk["remap"], "Check passes and flags the remap gate", chk)

        # --- candidate ownership --------------------------------------------------
        op_name, op_pw = f"e2e-op-{suffix}", uuid.uuid4().hex
        st, b = admin.post("/users", {"username": op_name, "password": op_pw, "role": "operator"})
        check(st == 201, "creates the test operator", b)
        op_id = b["id"]
        op = Client(args.base)
        st, _ = op.post("/auth/login", {"username": op_name, "password": op_pw})
        check(st == 200, "operator login")
        st, b = op.post(f"{C}/edit", {"path": ["interface lan0"], "lines": ["mtu 1500"]})
        check(st == 409, "another user cannot touch someone else's candidate", b)

        # --- commit ------------------------------------------------------------
        st, b = admin.post(f"{C}/commit", {"comment": "e2e"})
        check(st == 409 and b["error"]["code"] == "router_refused", "commit without acknowledging the remap is refused", b)
        d = b["error"].get("diagnostics") or {}
        check(d.get("reason") == "gate_remap" and d.get("gate_items"), "the gate refusal names its gate and what it is about", d)
        st, b = admin.post(
            f"{C}/commit",
            {"comment": "e2e jumbo", "confirmed_minutes": 2, "acknowledge_remap": True},
        )
        check(st == 200 and b["revision"] and b["confirm_deadline"], "commit confirmed accepted with a deadline", b)
        web_revision = b["revision"]

        st, revs = admin.get(f"{R}/config/revisions")
        check(
            revs["revisions"][0]["comment"] == f"[prisma-web:{user}] e2e jumbo",
            "commit comment carries the web user",
            revs["revisions"][0],
        )
        st, p = admin.get(f"{R}/config/pending")
        check(p["pending"] and p["pending"]["can_confirm"] and p["pending"]["by"] == user, "pending commit visible to the author", p)
        check(p["pending"]["source"] == "box" and p["pending"]["deadline"] and p["pending"]["revision"],
              "the pending window is read from the box (GetPendingConfirm), with its deadline and revision", p)
        st, p_op = op.get(f"{R}/config/pending")
        check(p_op["pending"] and not p_op["pending"]["can_confirm"], "another operator cannot confirm", p_op)
        st, b = op.post(f"{R}/config/confirm")
        check(st == 409, "confirmation by another operator is refused", b)
        st, b = admin.post(f"{R}/config/confirm")
        check(st == 200, "author confirms", b)
        st, p = admin.get(f"{R}/config/pending")
        check(p["pending"] is None, "nothing pending after confirming", p)

        st, audit = admin.get(f"/audit?router_id={router_id}&limit=50")
        actions = [e["action"] for e in audit["items"]]
        commit = next((e for e in audit["items"] if e["action"] == "config.commit" and e["success"]), None)
        check(commit and "mtu 9000" in commit["details"]["diff"], "log keeps the commit diff", commit)
        check(any(e["action"] == "config.commit" and not e["success"] for e in audit["items"]), "log keeps the refused commit")
        check("config.confirm" in actions, "log keeps the confirmation", actions)
        # The box's commit event carries the revision (Prisma 0.149.2): matched, not logged twice (#30).
        time.sleep(2)
        st, audit = admin.get(f"/audit?router_id={router_id}&action=box.commit&limit=20")
        dup = [e for e in audit["items"] if (e.get("details") or {}).get("revision") == web_revision]
        check(not dup, f"the web commit's own event ({web_revision}) is not logged again as a change on the device", dup)

        # --- undo: back to the previous revision ---------------------------------------
        st, c2 = admin.post(f"{R}/config/candidates", {"from_revision": 1})
        C2 = f"{R}/config/candidates/{c2['candidate_id']}"
        st, b = admin.post(f"{C2}/commit", {"comment": "e2e: undo", "acknowledge_remap": True})
        check(st == 200, "rollback to the previous revision", b)
        st, running2 = admin.get(f"{R}/config/running")
        check("mtu 9000" not in running2["text"], "configuration is back to what it was", running2["revision"])
        st, revs2 = admin.get(f"{R}/config/revisions")
        check(len(revs2["revisions"]) == n_revs0 + 2, "two new revisions (commit and rollback)")

        cgnat_forms_checks(admin, R)

        # --- stale base: reopen and apply again (#10) ---------------------------------
        st, ca = admin.post(f"{R}/config/candidates")
        CA = f"{R}/config/candidates/{ca['candidate_id']}"
        admin.post(f"{CA}/edit", {"path": ["interface lan0"], "lines": ["description e2e mine"]})
        st, cb = admin.post(f"{R}/config/candidates")
        CB = f"{R}/config/candidates/{cb['candidate_id']}"
        admin.post(f"{CB}/edit", {"path": ["interface wg0"], "lines": ["description e2e theirs"]})
        st, b = admin.post(f"{CB}/commit", {"comment": "e2e: someone else"})
        check(st == 200, "another change lands first", b)
        st, b = admin.post(f"{CA}/commit", {"comment": "e2e: mine"})
        check(st == 409 and b["error"]["code"] == "candidate_stale" and "reopen" in b["error"]["message"],
              "a commit on a moved base answers candidate_stale and says to reopen", b)
        admin.delete(CA)
        st, cc = admin.post(f"{R}/config/candidates")
        CC = f"{R}/config/candidates/{cc['candidate_id']}"
        st, b = admin.post(f"{CC}/edit", {"path": ["interface lan0"], "lines": ["description e2e mine"]})
        st, cmp = admin.get(f"{CC}/compare")
        diff = cmp.get("diff", "")
        added = [l for l in diff.splitlines() if l.startswith("+")]
        removed = [l for l in diff.splitlines() if l.startswith("-")]
        check(st == 200 and any("description e2e mine" in l for l in added) and not any("e2e theirs" in l for l in removed),
              "re-applied on the new base, the diff adds my line and does not revert theirs", diff)
        admin.delete(CC)
        st, b = admin.post(f"{R}/config/candidates", {"from_revision": 1})
        st, b = admin.post(f"{R}/config/candidates/{b['candidate_id']}/commit", {"comment": "e2e: undo theirs"})
        check(st == 200, "the other change is undone", b)

        # --- console ---------------------------------------------------------------
        st, b = admin.post(f"{R}/show", {"command": "show bgp summary"})
        check(st == 200 and "Neighbor" in b["text"], "console runs show", b)
        st, b = admin.post(f"{R}/show", {"command": "configure terminal"})
        check(st == 422, "console refuses a configuration command", b)
        st, audit = admin.get(f"/audit?router_id={router_id}&action=router.command&limit=5")
        check(len(audit["items"]) >= 2, "console commands go to the log", audit)
        st, b = Client(args.base).post(f"{R}/show", {"command": "show version"})
        check(st == 401, "console requires a session")

        # Prisma 0.148.4/0.148.5: a long Show holds the account's operational
        # process, and the status monitor times out behind it (issue #14).
        import threading
        result = {}
        t = threading.Thread(
            target=lambda: result.update(r=admin.post(f"{R}/show", {"command": "ping 2001:db8:100::1 count 40"}))
        )
        t.start()
        seen = []
        for _ in range(11):
            time.sleep(1)
            s_ = next(x for x in admin.get("/routers/status")[1] if x["id"] == router_id)
            seen.append("busy" if s_.get("busy") else ("online" if s_["online"] else "OFFLINE"))
        t.join()
        check(result["r"][0] == 200, "long ping through the console finishes", result.get("r"))
        check("busy" in seen, "the monitor marks the router as busy during the command", seen)
        check("OFFLINE" not in seen, f"a long console command does not take the router offline ({', '.join(seen)})", seen)

        # --- operational -------------------------------------------------------------
        for path, key in [("/pools", "pools"), ("/bgp", "neighbors"), ("/interfaces", "interfaces")]:
            st, b = admin.get(R + path)
            check(st == 200 and b[key], f"GET {path} returns {key}", b)
        st, b = admin.get(R + "/system")
        check(st == 200 and b.get("boot_time") and b.get("dataplane_restarted") is False,
              "uptime breakdown present, no dataplane restart on the plain mock", b)
        # Memory, worker load and link speed in numbers (Prisma 0.149.2, #25).
        loads = b.get("worker_load") or []
        check(b.get("memory_total_bytes", 0) > 0 and 0 < b.get("memory_used_bytes", 0) <= b["memory_total_bytes"]
              and 0 < b.get("memory_hugepages_bytes", 0) <= b["memory_used_bytes"],
              "GetSystem carries memory in numbers, hugepages within the used", b)
        check(len(loads) == b["workers"] and all(0 <= w["busy_ratio"] <= 1 and "vectors_per_call" in w and "loops_per_second" in w for w in loads),
              f"GetSystem carries a WorkerLoad per worker ({', '.join(str(w['busy_ratio']) for w in loads)} busy)", b)
        # CPU topology and per-CPU usage (Prisma 0.152.9, #87).
        st, b = admin.get(R + "/system")
        t = b.get("cpu_topology") or {}
        check(t.get("sockets") == 2 and t.get("physical_cores") == 8 and t.get("threads_per_core") == 1 and t.get("numa_nodes") == 2
              and len(t.get("cpus") or []) == t.get("logical_cpus") == 8 and "Xeon" in t.get("model", ""),
              f"GetSystem carries the CPU topology ({t.get('sockets')} sockets, {t.get('physical_cores')} cores, {t.get('model')})", t)
        planes = {c["cpu"]: c["plane"] for c in t.get("cpus") or []}
        check(planes.get(0) == "control-plane" and planes.get(2) == "main" and planes.get(3) == "worker",
              "each logical CPU carries its plane", planes)
        usage = b.get("cpu_usage") or []
        check(len(usage) == 8 and all(0 <= u["busy_percent"] <= 100 for u in usage)
              and all(u["polling"] == (planes.get(u["cpu"]) == "worker") for u in usage) and b.get("cpu_usage_at"),
              f"and each CPU's usage over the last minute, the workers polling ({', '.join(str(round(u['busy_percent'])) for u in usage)}%)", b)
        check("Xeon" in b.get("cpu_cores_text", ""), "and the show system cpu cores screen", b.get("cpu_cores_text"))
        st, h = admin.get(R + "/cpu-history?minutes=60")
        rows = (h or {}).get("samples", [])
        check(st == 200 and rows and all(len(x.get("cpus") or []) == 8 and x.get("workers") and x.get("at") for x in rows),
              f"cpu-history gives each sample's CPUs and workers ({len(rows)} samples)", h)
        for q, code in (("minutes=0", 422), ("minutes=1441", 422)):
            st, h = admin.get(R + "/cpu-history?" + q)
            check(st == code, f"cpu-history refuses {q} ({code})", h)
        # policy-options' lists and FRR's, as fields (Prisma 0.149.24, #89).
        st, t = admin.get(R + "/config/typed?areas=policy,frr_lists")
        pol = (t or {}).get("policy") or {}
        check(st == 200 and [l["name"] for l in pol.get("prefix_lists", [])] == ["BOGONS", "OWN-PREFIXES"]
              and pol["communities"][0] == {"name": "CUSTOMERS", "members": ["65000:100", "65000:110"]}
              and pol["large_communities"] and pol["extended_communities"],
              "GetConfig area policy: policy-options' prefix-lists and communities with their members", t)
        frr = (t or {}).get("frr_lists") or {}
        check([(l["family"], l["name"]) for l in frr.get("prefix_lists", [])] == [("ipv4", "FRR-DEFAULT"), ("ipv6", "FRR-DEFAULT6")]
              and frr["bgp_lists"][0]["kind"] == "community" and frr["bgp_lists"][0]["entries"][0]["value"] == "65535:666",
              "GetConfig area frr_lists: FRR's prefix-lists and community lists", frr)
        st, c = admin.post(f"{R}/config/candidates")
        C = f"{R}/config/candidates/{c['candidate_id']}"
        st1, _ = admin.post(f"{C}/edit", {"path": ["policy-options", "prefix-list E2E-LIST"], "lines": ["192.0.2.0/24"]})
        st2, _ = admin.post(f"{C}/edit", {"path": ["policy-options"], "lines": ["no community NO-EXPORT-CUST", "community E2E-C members 65000:7"]})
        st, t = admin.get(f"{R}/config/typed?areas=policy&candidate={c['candidate_id']}")
        pol = (t or {}).get("policy") or {}
        check(st1 == st2 == 200 and any(l["name"] == "E2E-LIST" and l["members"] == ["192.0.2.0/24"] for l in pol.get("prefix_lists", []))
              and [l["name"] for l in pol.get("communities", [])] == ["CUSTOMERS", "E2E-C"],
              "the lists are written as lines and read back as fields from the candidate", t)
        admin.delete(C)
        st, b = admin.get(R + "/interfaces")
        speeds = {i["name"]: i.get("speed_bps") for i in b["interfaces"]}
        check(st == 200 and speeds.get("wan0") == 10_000_000_000 and speeds.get("lan0.20") == 4_294_967_295_000 and speeds.get("wg0") == 0,
              "interfaces carry speed_bps: 10G, VPP's unknown (4294967295000) and none", speeds)

        # --- routing policies (Prisma 0.148.12, #21) -------------------------------
        st, b = admin.get(R + "/policies")
        names = [p["name"] for p in (b or {}).get("policies", [])]
        check(st == 200 and "TRANSIT-IN" in names, "ListPolicies lists the policies with their terms", b)
        st, b = admin.get(R + "/policies/counters")
        uses = (b or {}).get("uses", [])
        check(st == 200 and any(not u["counted"] for u in uses), "counters keep 'no counter' apart from zero", b)
        check(any(not t["compiled"] for u in uses for t in u["terms"]), "counters mark a term not compiled at a use", b)
        st, b = admin.get(R + "/policies/counters?policy=NOPE")
        check(st == 404, "counters of an unknown policy answer NOT_FOUND", b)
        st, b = admin.post(R + "/policies/test", {"policy": "TRANSIT-IN", "prefix": "10.1.0.0/16", "attach_point": "import"})
        check(st == 200 and b["verdict"] == "reject" and b["decided_term"] == "bogons" and b["steps"],
              "TestPolicy: a bogon is rejected by term bogons", b)
        st, b = admin.post(R + "/policies/test", {"policy": "TRANSIT-IN", "prefix": "198.51.100.0/24",
                                                  "attributes": {"community": "65001:10"}})
        check(st == 200 and b["verdict"] == "accept" and b["route_after"].get("local-preference") == "200",
              "TestPolicy: a customer route is accepted and shows the route after the sets", b)
        st, b = admin.post(R + "/policies/test", {"policy": "NOPE", "prefix": "198.51.100.0/24"})
        check(st == 404 and "NOPE" in b["error"]["message"], "TestPolicy of an unknown policy answers NOT_FOUND", b)
        st, b = admin.post(R + "/policies/test", {"policy": "TRANSIT-IN", "prefix": "198.51.100.0/24", "attach_point": "nowhere"})
        check(st == 422, "TestPolicy at an unknown attach point answers INVALID_ARGUMENT", b)

        route_checks(admin, R)
        # Last: they leave the box in maintenance, where the monitor and telemetry leave it alone (#52).
        system_checks(admin, R, router_id)
    finally:
        if op_id:
            admin.delete(f"/users/{op_id}")
        if router_id:
            admin.delete(f"/routers/{router_id}")

    print(f"\n{PASSED} checks passed")


if __name__ == "__main__":
    main()
