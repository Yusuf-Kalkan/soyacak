"""Handle S3 uploads and persist dataset summaries in DynamoDB."""

import json
import logging
import os
import re
from contextlib import closing
from urllib.parse import unquote_plus

import boto3
from botocore.exceptions import ClientError

from csv_profile import CSVProfileError, MAX_FILE_BYTES, profile_file


logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
s3 = boto3.client("s3")
dynamodb = boto3.client("dynamodb")
UPLOAD_KEY = re.compile(r"uploads/([a-z0-9-]{1,64})/([a-f0-9]{32})\.(csv|json)")


def handler(event, context):
    for record in event.get("Records", []):
        bucket = record["s3"]["bucket"]["name"]
        s3_object = record["s3"]["object"]
        match = UPLOAD_KEY.fullmatch(unquote_plus(s3_object["key"]))
        if bucket != os.environ["UPLOAD_BUCKET"] or match is None:
            continue

        owner, upload_id, extension = match.groups()
        key = {"owner": {"S": owner}, "upload_id": {"S": upload_id}}
        try:
            if s3_object["size"] > MAX_FILE_BYTES:
                raise CSVProfileError("File exceeds the 2 MiB upload limit.")
            response = s3.get_object(
                Bucket=bucket, Key=match[0], IfMatch='"' + s3_object["eTag"] + '"'
            )
            with closing(response["Body"]) as stream:
                profile = profile_file(stream.read(MAX_FILE_BYTES + 1), extension)
            status, field, payload = "COMPLETED", "profile_json", json.dumps(profile, allow_nan=False)
        except CSVProfileError as error:
            status, field, payload = "FAILED", "error_message", str(error)
        except ClientError as error:
            if error.response["Error"]["Code"] == "PreconditionFailed":
                logger.info("Skipped superseded upload %s", upload_id)
                continue
            raise

        try:
            dynamodb.update_item(
                TableName=os.environ["UPLOADS_TABLE"],
                Key=key,
                ConditionExpression="#status = :pending",
                UpdateExpression="SET #status = :status, #payload = :payload, processed_at = :time REMOVE expires_at",
                ExpressionAttributeNames={"#status": "status", "#payload": field},
                ExpressionAttributeValues={
                    ":pending": {"S": "PENDING"},
                    ":status": {"S": status},
                    ":payload": {"S": payload},
                    ":time": {"S": record["eventTime"]},
                },
            )
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            logger.info("Skipped already processed upload %s", upload_id)
            continue
        logger.info("Upload %s finished with status %s", upload_id, status)
