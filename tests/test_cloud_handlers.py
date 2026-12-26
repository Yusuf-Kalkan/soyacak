"""Cloud-handler contract tests with mocked AWS clients; no credentials or network."""
import importlib
import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
ENV = {"UPLOAD_BUCKET": "test-bucket", "UPLOADS_TABLE": "test-table",
       "AWS_REGION": "eu-north-1", "ENTRA_TENANT_ID": "test-tenant",
       "ENTRA_WEB_CLIENT_ID": "test-client", "OWNER_SECRET_ARN": "test-secret"}


class HandlerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.dict(os.environ, ENV)
        cls.env.start()
        with patch("boto3.client"), patch("boto3.resource"):
            cls.api = importlib.import_module("api")
            cls.worker = importlib.import_module("analyze_upload")

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()

    def setUp(self):
        self.api.s3.reset_mock()
        self.api.table.reset_mock()
        self.api.vault.reset_mock()
        self.api._owner_secret.cache_clear()
        self.api.vault.get_secret_value.return_value = {"SecretString": "test-key"}
        self.api.s3.generate_presigned_url.return_value = "https://example.invalid/upload"
        self.worker.s3.reset_mock()
        self.worker.dynamodb.reset_mock()
        self.worker.dynamodb.update_item.side_effect = None
        self.worker.s3.get_object.side_effect = None

    def event(self, route, body=None, oid="user-a", upload_id=None):
        return {"routeKey": route, "body": json.dumps(body) if body is not None else None,
                "requestContext": {"authorizer": {"jwt": {"claims": {
                    "tid": "test-tenant", "azp": "test-client", "oid": oid}}}},
                "pathParameters": {"id": upload_id} if upload_id else {}}

    def upload_event(self, extension="json", size=10):
        key = "uploads/" + "a"*64 + "/" + "b"*32 + "." + extension
        return {"Records": [{"eventTime":"2026-12-26T12:00:00Z", "s3":{
            "bucket":{"name":"test-bucket"}, "object":{"key":key,"size":size,"eTag":"xyz"}}}]}

    def test_csv_uploads_signed_with_extension_and_length(self):
        for filename in ("data.CSV", "data.csv"):
            result = self.api.handler(self.event("POST /uploads", {"filename":filename,"size":22}), None)
            self.assertEqual(result["statusCode"], 201)
            params = self.api.s3.generate_presigned_url.call_args.kwargs["Params"]
            self.assertTrue(params["Key"].endswith(filename[filename.rfind("."):].lower()))
            self.assertEqual(params["ContentLength"], 22)
            self.assertEqual(params["IfNoneMatch"], "*")
            self.assertEqual(self.api.table.put_item.call_args.kwargs["Item"]["status"], "PENDING")

    def test_reject_invalid_uploads(self):
        for body in ({"filename":"data.JSON","size":1}, {"filename":"data.json","size":22}, {"filename":"evil.exe","size":1}, {"filename":"../x.csv","size":1},
                     {"filename":"data.csv","size":0}, {"filename":"data.csv","size":2**21+1}):
            self.assertEqual(self.api.handler(self.event("POST /uploads", body), None)["statusCode"], 400)
        self.api.s3.generate_presigned_url.assert_not_called()

    def test_get_scoped_to_owner(self):
        self.api.table.get_item.return_value = {}
        for oid in ("user-a","user-b"):
            self.assertEqual(self.api.handler(self.event("GET /uploads/{id}", oid=oid, upload_id="a"*32), None)["statusCode"], 404)
        calls = self.api.table.get_item.call_args_list[-2:]
        self.assertNotEqual(calls[0].kwargs["Key"]["owner"], calls[1].kwargs["Key"]["owner"])
        self.assertTrue(all(call.kwargs["Key"]["upload_id"]=="a"*32 for call in calls))

    def test_wrong_tenant_denied(self):
        event = self.event("GET /uploads")
        event["requestContext"]["authorizer"]["jwt"]["claims"]["tid"] = "other"
        self.assertEqual(self.api.handler(event,None)["statusCode"],403)
        self.api.table.query.assert_not_called()

    def test_worker_profiles_json_and_updates_only_pending(self):
        self.worker.s3.get_object.return_value = {"Body":io.BytesIO(b'[{"x":5},{"x":10}]')}
        self.worker.handler(self.upload_event(),None)
        args = self.worker.dynamodb.update_item.call_args.kwargs
        self.assertEqual(args["ConditionExpression"], "#status = :pending")
        self.assertEqual(args["ExpressionAttributeValues"][":status"]["S"],"COMPLETED")
        self.assertEqual(json.loads(args["ExpressionAttributeValues"][":payload"]["S"])["rows"],2)

    def test_worker_malformed_and_replay(self):
        self.worker.s3.get_object.return_value = {"Body":io.BytesIO(b"[bad")}
        self.worker.handler(self.upload_event(),None)
        args = self.worker.dynamodb.update_item.call_args.kwargs
        self.assertEqual(args["ExpressionAttributeValues"][":status"]["S"],"FAILED")
        self.worker.s3.get_object.return_value = {"Body":io.BytesIO(b"x\n1\n")}
        self.worker.dynamodb.update_item.side_effect = ClientError(
            {"Error":{"Code":"ConditionalCheckFailedException","Message":"duplicate or missing record"}}, "UpdateItem")
        self.worker.handler(self.upload_event("csv"),None)  # should not recreate or retry a completed/missing row


if __name__ == "__main__":
    unittest.main()
