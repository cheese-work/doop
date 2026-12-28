"""Exercise the exact-head approval gate with fixture responses from GitHub."""
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from gate import check_pr


REPO = "example/doop"
HEAD = "a" * 40
BASE = "b" * 40
PULL = f"repos/{REPO}/pulls/396"
PERMISSIONS = f"repos/{REPO}/collaborators/reviewer/permission"


def review(login="reviewer", association="CONTRIBUTOR", state="APPROVED", head=HEAD, user_type="User"):
    return {
        "state": state,
        "user": {"login": login, "type": user_type},
        "commit_id": head,
        "author_association": association,
    }


class PolicyApproval(unittest.TestCase):
    def verdict(self, reviews, permission):
        calls = []

        def api(path):
            calls.append(path)
            if path == PULL:
                return {"head": {"sha": HEAD}, "user": {"login": "author"}}
            if path == PULL + "/reviews":
                return reviews
            if path == PERMISSIONS:
                if isinstance(permission, Exception):
                    raise permission
                return {"permission": permission}
            self.fail(f"unexpected lookup: {path}")

        with (
            patch("gate.changed_paths", return_value=[".github/ci-policy/check.py"]),
            patch("gate.extract_head"),
            patch("gate.ci_check.check", return_value=([], [])),
        ):
            violations = check_pr(Path("."), REPO, 396, BASE, HEAD, False, "cheese/main", api)
        return [v.rule for v in violations], calls[2:]

    def test_contributor_with_effective_repo_write_can_approve(self):
        for permission in ("write", "admin"):
            with self.subTest(permission=permission):
                self.assertEqual(([], [PERMISSIONS]), self.verdict([review()], permission))

    def test_association_cannot_substitute_for_repo_write(self):
        for permission in ("read", "none", None):
            with self.subTest(permission=permission):
                self.assertEqual(
                    (["policy-changed"], [PERMISSIONS]),
                    self.verdict([review(association="MEMBER")], permission),
                )

    def test_unavailable_permission_fails_closed(self):
        error = subprocess.CalledProcessError(1, ["gh", "api"], stderr="HTTP 404")
        self.assertEqual((["policy-changed"], [PERMISSIONS]), self.verdict([review()], error))

    def test_ineligible_reviews_do_not_query_permissions(self):
        for reviews in (
            [review(login="author")],
            [review(user_type="Bot")],
            [review(head=BASE)],
            [review(), review(state="CHANGES_REQUESTED")],
            [review(), review(state="DISMISSED")],
        ):
            with self.subTest(reviews=reviews):
                self.assertEqual((["policy-changed"], []), self.verdict(reviews, "write"))
