variable "web_origins" {
  description = "Exact browser origins allowed to call the API and upload to S3."
  type        = list(string)
  default = [
    "http://localhost:5173",
    "https://dvweb29d41fe2adb1c6ec.z1.web.core.windows.net",
  ]
  validation {
    condition     = length(var.web_origins) > 0 && alltrue([for origin in var.web_origins : can(regex("^https://[^/]+$|^http://localhost:[0-9]+$", origin)) && !strcontains(origin, "*")])
    error_message = "Use exact HTTPS origins or localhost with a port, without a trailing slash."
  }
}

locals {
  entra_tenant_id     = "0139da49-1925-4bf8-959f-30ff0b79025d"
  entra_api_client_id = "c26721d1-a28c-41e3-abd1-ff0dbb87c555"
  entra_web_client_id = "3e0d6bf8-a4cc-41f1-b4fe-b54db3b1b235"
  api_routes          = toset(["GET /uploads", "GET /uploads/{id}", "POST /uploads"])
}

resource "aws_s3_bucket_cors_configuration" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  cors_rule {
    allowed_origins = var.web_origins
    allowed_methods = ["PUT"]
    allowed_headers = ["content-type", "if-none-match"]
    max_age_seconds = 300
  }
}

resource "aws_secretsmanager_secret" "owner_key" {
  name_prefix = "datavault-owner-key-"
  description = "HMAC key used to derive DataVault user partition identifiers."
}

ephemeral "aws_secretsmanager_random_password" "owner_key" {
  password_length     = 64
  exclude_punctuation = true
}

resource "aws_secretsmanager_secret_version" "owner_key" {
  secret_id                = aws_secretsmanager_secret.owner_key.id
  secret_string_wo         = ephemeral.aws_secretsmanager_random_password.owner_key.random_password
  secret_string_wo_version = 1
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/datavault-api"
  retention_in_days = 7
}

resource "aws_iam_role" "api" {
  name               = "datavault-api-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "api" {
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.uploads.arn}/uploads/*"]
  }
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query"]
    resources = [aws_dynamodb_table.uploads.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.owner_key.arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }
}

resource "aws_iam_role_policy" "api" {
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

data "archive_file" "api" {
  type        = "zip"
  source_file = "${path.module}/../../backend/api.py"
  output_path = "${path.module}/.terraform/datavault-api.zip"
}

resource "aws_lambda_function" "api" {
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256
  function_name    = "datavault-api"
  role             = aws_iam_role.api.arn
  handler          = "api.handler"
  runtime          = "python3.13"
  timeout          = 10
  memory_size      = 256

  environment {
    variables = {
      UPLOAD_BUCKET       = aws_s3_bucket.uploads.id
      UPLOADS_TABLE       = aws_dynamodb_table.uploads.name
      OWNER_SECRET_ARN    = aws_secretsmanager_secret.owner_key.arn
      ENTRA_TENANT_ID     = local.entra_tenant_id
      ENTRA_WEB_CLIENT_ID = local.entra_web_client_id
    }
  }

  depends_on = [aws_iam_role_policy.api, aws_secretsmanager_secret_version.owner_key]
}

resource "aws_apigatewayv2_api" "datavault" {
  name          = "datavault"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = var.web_origins
    allow_methods = ["GET", "POST", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 300
  }
}

resource "aws_apigatewayv2_authorizer" "entra" {
  api_id           = aws_apigatewayv2_api.datavault.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  name             = "microsoft-entra"

  jwt_configuration {
    issuer   = "https://login.microsoftonline.com/${local.entra_tenant_id}/v2.0"
    audience = [local.entra_api_client_id]
  }
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.datavault.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "api" {
  for_each = local.api_routes

  api_id               = aws_apigatewayv2_api.datavault.id
  route_key            = each.value
  target               = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.entra.id
  authorization_scopes = ["access_as_user"]
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.datavault.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 20
    throttling_rate_limit  = 10
  }
}

resource "aws_lambda_permission" "api" {
  statement_id  = "AllowDataVaultGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.datavault.execution_arn}/*"
}

output "api_url" {
  value = aws_apigatewayv2_api.datavault.api_endpoint
}

output "owner_secret_name" {
  description = "Secrets Manager resource name for demo verification."
  value       = aws_secretsmanager_secret.owner_key.name
}
