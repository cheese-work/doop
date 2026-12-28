"""Replay with python3 -m unittest discover -s .github/ci-policy."""
import unittest
from pathlib import Path

from check import Workflow, check, workflow_rules


class RunnerPermissions(unittest.TestCase):
    def violations(self, runners, job_permissions=None, workflow_permissions=None):
        jobs = {name: {"runs-on": runner} for name, runner in runners.items()}
        if job_permissions is not None:
            jobs["job"]["permissions"] = job_permissions
        doc = {"jobs": jobs, "permissions": workflow_permissions}
        workflow = Workflow("example.yml", "manual", {}, doc)
        return [v for v in workflow_rules(workflow, False, False, True, "cheese/main", {}) if v.rule == "R9"]

    def test_self_hosted_write_and_hosted_control(self):
        violations = self.violations(
            {"job": ["self-hosted", "cheese-c00-deploy"], "hosted": "ubuntu-latest"},
            workflow_permissions={"deployments": "write"},
        )
        self.assertEqual(1, len(violations))
        self.assertIn("job job", violations[0].reason)

    def test_explicit_override_and_read(self):
        for read_only in ({}, {"contents": "read"}, "read-all"):
            self.assertEqual([], self.violations({"job": "self-hosted"}, read_only, "write-all"))

    def test_dynamic_platform_and_runner_group_fail_closed(self):
        for runner in ("${{ matrix.runner }}", {"group": "private-runners"}, "cheese-x99-gate"):
            self.assertEqual(1, len(self.violations({"job": runner}, {"id-token": "write"})))

    def test_self_hosted_permissions_must_be_explicit_at_job_or_workflow_level(self):
        runners = {"job": "self-hosted", "hosted": "ubuntu-latest"}
        violations = self.violations(runners)
        self.assertEqual(1, len(violations))
        self.assertIn("job job", violations[0].reason)
        self.assertEqual([], self.violations(runners, workflow_permissions={"contents": "read"}))
        self.assertEqual([], self.violations(runners, job_permissions={}))

    def test_guard_reads_the_real_workflows(self):
        violations, _ = check(Path("."), "cheese-work/doop", True, "cheese/main")
        self.assertFalse([v for v in violations if v.rule == "R9"])


if __name__ == "__main__":
    unittest.main()
