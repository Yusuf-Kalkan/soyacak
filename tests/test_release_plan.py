import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_release_plan import verify_plan


def change(address, actions, mode="managed"):
    return {"address": address, "mode": mode, "change": {"actions": actions}}


class ReleasePlanTests(unittest.TestCase):
    def test_known_aws_updates(self):
        plan = {"resource_changes": [
            change("aws_lambda_function.api", ["update"]),
            change("aws_lambda_function.worker", ["update"]),
            change("aws_s3_bucket_notification.uploads", ["update"]),
            change("aws_s3_bucket.uploads", ["no-op"]),
            change("data.aws_caller_identity.current", ["read"], "data"),
        ]}
        self.assertEqual(verify_plan(plan, "aws"), [])

    def test_azure_no_changes(self):
        self.assertEqual(verify_plan({"resource_changes": []}, "azure"), [])
        self.assertTrue(verify_plan({"resource_changes": [
            change("azurerm_storage_account.web", ["update"])
        ]}, "azure"))

    def test_unplanned_add_destroy_replace(self):
        for actions in (["create"], ["delete"], ["delete", "create"], ["create", "delete"]):
            self.assertTrue(verify_plan({"resource_changes": [
                change("aws_lambda_function.api", actions)
            ]}, "aws"))

    def test_unplanned_resource_update(self):
        self.assertTrue(verify_plan({"resource_changes": [
            change("aws_iam_role_policy.api", ["update"])
        ]}, "aws"))

    def test_missing_plan_fails_closed(self):
        with self.assertRaises(ValueError):
            verify_plan({}, "aws")
