"""Create local test users in the 'copilot' Keycloak realm. DEVELOPMENT ONLY.

    set KC_BOOTSTRAP_ADMIN_USERNAME / KC_BOOTSTRAP_ADMIN_PASSWORD   (the values in your .env)
    set DEV_USER_PASSWORD=<a password for the test users, at least 8 characters>
    python infra/keycloak/create_dev_users.py

Safe to run again: existing users get the password reset and the role re-applied.
It refuses to talk to anything that is not localhost.
Needs the `httpx` package (already installed with the API's dev dependencies).
"""

import argparse
import os
import sys
from urllib.parse import urlparse

import httpx

USERS = [
    ("alice", "investigator"),
    ("sam", "supervisor"),
    ("audrey", "auditor"),
    ("ada", "admin"),
    ("mallory", "investigator"),  # a second investigator, to check people cannot see each other's cases
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--keycloak", default="http://localhost:8080")
    parser.add_argument("--realm", default="copilot")
    args = parser.parse_args()

    if urlparse(args.keycloak).hostname not in ("localhost", "127.0.0.1"):
        print("Refusing: this script only creates test users on a local Keycloak.")
        return 2
    try:
        admin, admin_pw = os.environ["KC_BOOTSTRAP_ADMIN_USERNAME"], os.environ["KC_BOOTSTRAP_ADMIN_PASSWORD"]
        user_pw = os.environ["DEV_USER_PASSWORD"]
    except KeyError as missing:
        print(f"Set the environment variable {missing} first (see the top of this file).")
        return 2
    if len(user_pw) < 8:
        print("DEV_USER_PASSWORD must be at least 8 characters.")
        return 2

    kc, realm = args.keycloak.rstrip("/"), args.realm
    try:
        token = httpx.post(
            f"{kc}/realms/master/protocol/openid-connect/token",
            data={"grant_type": "password", "client_id": "admin-cli", "username": admin, "password": admin_pw},
            timeout=15,
        )
    except httpx.HTTPError as exc:
        print(f"Cannot reach Keycloak at {kc}: {exc}")
        return 1
    if token.status_code != 200:
        print("Keycloak refused the admin login. Check KC_BOOTSTRAP_ADMIN_USERNAME / _PASSWORD.")
        return 1
    headers = {"Authorization": f"Bearer {token.json()['access_token']}"}
    base = f"{kc}/admin/realms/{realm}"

    roles_resp = httpx.get(f"{base}/roles", headers=headers, timeout=15)
    if roles_resp.status_code != 200:
        print(f"Realm '{realm}' was not found. Import infra/keycloak/copilot-realm.json first.")
        return 1
    roles = {r["name"]: r for r in roles_resp.json()}

    for name, role in USERS:
        if role not in roles:
            print(f"Role '{role}' is missing from the realm; re-import the realm file.")
            return 1
        found = httpx.get(f"{base}/users", headers=headers, params={"username": name, "exact": "true"}, timeout=15).json()
        if found:
            uid, action = found[0]["id"], "updated"
        else:
            created = httpx.post(
                f"{base}/users",
                headers=headers,
                timeout=15,
                json={"username": name, "enabled": True, "email": f"{name}@example.invalid", "emailVerified": True,
                      "firstName": name.title(), "lastName": "Test"},
            )
            if created.status_code != 201:
                print(f"Could not create {name}: {created.status_code} {created.text[:120]}")
                return 1
            uid, action = created.headers["location"].rsplit("/", 1)[1], "created"
        httpx.put(f"{base}/users/{uid}/reset-password", headers=headers, timeout=15,
                  json={"type": "password", "value": user_pw, "temporary": False}).raise_for_status()
        httpx.post(f"{base}/users/{uid}/role-mappings/realm", headers=headers, timeout=15, json=[roles[role]]).raise_for_status()
        print(f"{action:8s} {name:8s} role: {role}")
    print("Done. Sign in at the web app with these usernames and the DEV_USER_PASSWORD you chose.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
