terraform {
  required_version = ">= 1.11.0"
  backend "s3" {
    key          = "datavault/aws.tfstate"
    encrypt      = true
    use_lockfile = true
  }
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }
}

variable "region" {
  type    = string
  default = "eu-north-1"
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "DataVault" }
  }
}

resource "aws_s3_bucket" "uploads" {
  bucket_prefix = "datavault-uploads-"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket                  = aws_s3_bucket.uploads.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_dynamodb_table" "uploads" {
  name         = "datavault-uploads"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "owner"
  range_key    = "upload_id"

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  attribute {
    name = "owner"
    type = "S"
  }

  attribute {
    name = "upload_id"
    type = "S"
  }
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/aws/lambda/datavault-analyze"
  retention_in_days = 7
}

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "worker" {
  name               = "datavault-analysis-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "worker" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.uploads.arn}/uploads/*"]
  }
  statement {
    actions   = ["dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.uploads.arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.worker.arn}:*"]
  }
}

resource "aws_iam_role_policy" "worker" {
  role   = aws_iam_role.worker.id
  policy = data.aws_iam_policy_document.worker.json
}

data "archive_file" "worker" {
  type        = "zip"
  output_path = "${path.module}/.terraform/datavault-analysis.zip"

  source {
    content  = file("${path.module}/../../backend/analyze_upload.py")
    filename = "analyze_upload.py"
  }
  source {
    content  = file("${path.module}/../../backend/csv_profile.py")
    filename = "csv_profile.py"
  }
}

resource "aws_lambda_function" "worker" {
  filename         = data.archive_file.worker.output_path
  source_code_hash = data.archive_file.worker.output_base64sha256
  function_name    = "datavault-analyze"
  role             = aws_iam_role.worker.arn
  handler          = "analyze_upload.handler"
  runtime          = "python3.13"
  timeout          = 30
  memory_size      = 256

  environment {
    variables = {
      UPLOAD_BUCKET = aws_s3_bucket.uploads.id
      UPLOADS_TABLE = aws_dynamodb_table.uploads.name
    }
  }

  depends_on = [aws_iam_role_policy.worker]
}

resource "aws_lambda_permission" "uploads" {
  statement_id  = "AllowDataVaultUploads"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.worker.function_name
  principal     = "s3.amazonaws.com"
  source_arn    = aws_s3_bucket.uploads.arn
}

resource "aws_s3_bucket_notification" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  # CSV and JSON have disjoint suffixes; avoid invoking on other objects.
  lambda_function {
    lambda_function_arn = aws_lambda_function.worker.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "uploads/"
    filter_suffix       = ".csv"
  }
  lambda_function {
    lambda_function_arn = aws_lambda_function.worker.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "uploads/"
    filter_suffix       = ".json"
  }
  depends_on = [aws_lambda_permission.uploads]
}

output "uploads_bucket" {
  value = aws_s3_bucket.uploads.id
}

output "uploads_table" {
  value = aws_dynamodb_table.uploads.name
}
