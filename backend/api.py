"""Issue scoped upload URLs and return the signed-in user's dataset analyses."""

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from datetime import UTC, datetime
from functools import cache

import boto3
from boto3.dynamodb.conditions import Key
from botocore.config import Config


logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
bucket = os.environ["UPLOAD_BUCKET"]
table = boto3.resource("dynamodb").Table(os.environ["UPLOADS_TABLE"])
region = os.environ["AWS_REGION"]
s3 = boto3.client(
    "s3",
    region_name=region,
    endpoint_url=f"https://s3.{region}.amazonaws.com",
    config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
)
vault = boto3.client("secretsmanager")
MAX_BYTES = 2 * 1024 * 1024
UPLOAD_ID = re.compile(r"[a-f0-9]{32}")


@cache
def _owner_secret():
    response = vault.get_secret_value(SecretId=os.environ["OWNER_SECRET_ARN"])
    return response["SecretString"].encode("utf-8")


def _response(status, body):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body),
    }


def _public_item(item, include_profile=False):
    keys = ("upload_id", "filename", "status", "created_at", "processed_at", "error_message")
    result = {key: item[key] for key in keys if key in item}
    if include_profile and "profile_json" in item:
        result["profile"] = json.loads(item["profile_json"])
    return result


def _create_upload(owner, event):
    try:
        body = json.loads(event.get("body") or "{}")
    except (TypeError, ValueError):
        return _response(400, {"error": "Provide a JSON request body."})
    if not isinstance(body, dict):
        return _response(400, {"error": "Provide a JSON object."})
    filename, size = body.get("filename"), body.get("size")
    if (
        not isinstance(filename, str)
        or not filename.lower().endswith(".csv")
        or not 5 <= len(filename) <= 180
        or any(ord(char) < 32 or char in "/\\" for char in filename)
    ):
        return _response(400, {"error": "Choose a CSV file with a valid filename. JSON uploads are not enabled."})
    if type(size) is not int or not 1 <= size <= MAX_BYTES:
        return _response(400, {"error": "Choose a non-empty CSV file up to 2 MiB."})

    upload_id = f"{time.time_ns() // 1_000_000:012x}{secrets.token_hex(10)}"
    extension = filename.rsplit(".", 1)[-1].lower()
    content_type = "application/octet-stream"
    url = s3.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": bucket,
            "Key": f"uploads/{owner}/{upload_id}.{extension}",
            "ContentLength": size,
            "ContentType": content_type,
            "IfNoneMatch": "*",
        },
        ExpiresIn=300,
    )
    table.put_item(
        Item={
            "owner": owner,
            "upload_id": upload_id,
            "filename": filename,
            "created_at": datetime.now(UTC).isoformat(),
            "status": "PENDING",
            "expires_at": int(time.time()) + 86400,
        },
        ConditionExpression="attribute_not_exists(upload_id)",
    )
    return _response(201, {
        "upload_id": upload_id,
        "url": url,
        "headers": {"Content-Type": content_type, "If-None-Match": "*"},
    })


def handler(event, context):
    jwt = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {})
    claims = jwt.get("claims", {})
    tenant, object_id = claims.get("tid"), claims.get("oid")
    if (
        tenant != os.environ["ENTRA_TENANT_ID"]
        or not object_id
        or claims.get("azp") != os.environ["ENTRA_WEB_CLIENT_ID"]
    ):
        return _response(403, {"error": "This Microsoft account cannot access Soyacak."})
    try:
        owner = hmac.new(_owner_secret(), f"{tenant}:{object_id}".encode(), hashlib.sha256).hexdigest()
        route = event.get("routeKey")
        if route == "POST /uploads":
            return _create_upload(owner, event)
        if route == "GET /uploads":
            items = table.query(
                KeyConditionExpression=Key("owner").eq(owner),
                ScanIndexForward=False,
                Limit=50,
            )["Items"]
            return _response(200, {"uploads": [_public_item(item) for item in items]})
        if route == "GET /uploads/{id}":
            upload_id = (event.get("pathParameters") or {}).get("id", "")
            if UPLOAD_ID.fullmatch(upload_id):
                item = table.get_item(
                    Key={"owner": owner, "upload_id": upload_id},
                    ConsistentRead=True,
                ).get("Item")
                if item:
                    return _response(200, _public_item(item, include_profile=True))
        return _response(404, {"error": "Upload not found."})
    except Exception:
        logger.exception("Soyacak request failed")
        return _response(500, {"error": "Soyacak could not process the request."})
