terraform {
  required_version = ">= 1.11.0"
  backend "s3" {
    key          = "datavault/aws-oidc.tfstate"
    encrypt      = true
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "reuse_github_provider" {
  description = "Use the account's existing GitHub OIDC provider when present."
  type        = bool
  default     = false
}

variable "state_bucket" {
  type = string
}

variable "uploads_bucket" {
  type = string
}

variable "api_id" {
  type = string
}

provider "aws" {
  region = "eu-north-1"
}

data "aws_caller_identity" "current" {}

locals {
  oidc_host = "token.actions.githubusercontent.com"
  repo      = "repo:Yusuf-Kalkan@184767817/soyacak@1494248602"
  subjects = {
    plan   = "${local.repo}:pull_request"
    deploy = "${local.repo}:ref:refs/heads/main"
  }
  account       = data.aws_caller_identity.current.account_id
  provider_arn  = var.reuse_github_provider ? "arn:aws:iam::${local.account}:oidc-provider/${local.oidc_host}" : aws_iam_openid_connect_provider.github[0].arn
  state_arn     = "arn:aws:s3:::${var.state_bucket}"
  uploads_arn   = "arn:aws:s3:::${var.uploads_bucket}"
  table_arn     = "arn:aws:dynamodb:eu-north-1:${local.account}:table/datavault-uploads"
  api_arns      = ["arn:aws:apigateway:eu-north-1::/apis/${var.api_id}", "arn:aws:apigateway:eu-north-1::/apis/${var.api_id}/*"]
  secret_arn    = "arn:aws:secretsmanager:eu-north-1:${local.account}:secret:datavault-owner-key-*"
  lambda_arns   = [for name in ["datavault-api", "datavault-analyze"] : "arn:aws:lambda:eu-north-1:${local.account}:function:${name}"]
  runtime_roles = [for name in ["datavault-api-lambda", "datavault-analysis-lambda"] : "arn:aws:iam::${local.account}:role/${name}"]
  log_arns      = [for name in ["datavault-api", "datavault-analyze"] : "arn:aws:logs:eu-north-1:${local.account}:log-group:/aws/lambda/${name}"]
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.reuse_github_provider ? 0 : 1
  url            = "https://${local.oidc_host}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "trust" {
  for_each = local.subjects

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      values   = [each.value]
    }
  }
}

resource "aws_iam_role" "github" {
  for_each           = local.subjects
  name               = "soyacak-github-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.trust[each.key].json
}

data "aws_iam_policy_document" "read" {
  statement {
    actions   = ["s3:GetBucketLocation", "s3:ListBucket"]
    resources = [local.state_arn]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${local.state_arn}/datavault/aws.tfstate"]
  }
  statement {
    actions   = ["s3:Get*", "s3:ListBucket"]
    resources = [local.uploads_arn]
  }
  statement {
    actions   = ["dynamodb:Describe*", "dynamodb:ListTagsOfResource"]
    resources = [local.table_arn]
  }
  statement {
    actions   = ["lambda:Get*", "lambda:ListTags", "lambda:ListVersionsByFunction"]
    resources = local.lambda_arns
  }
  statement {
    actions   = ["iam:GetRole", "iam:GetRolePolicy", "iam:ListRole*", "iam:ListAttachedRolePolicies"]
    resources = local.runtime_roles
  }
  statement {
    actions   = ["apigateway:GET"]
    resources = concat(local.api_arns, ["arn:aws:apigateway:eu-north-1::/tags/*"])
  }
  statement {
    actions   = ["secretsmanager:DescribeSecret", "secretsmanager:GetResourcePolicy", "secretsmanager:ListSecretVersionIds"]
    resources = [local.secret_arn]
  }
  statement {
    actions   = ["secretsmanager:GetRandomPassword", "logs:DescribeLogGroups"]
    resources = ["*"]
  }
  statement {
    actions   = ["logs:ListTagsForResource", "logs:ListTagsLogGroup"]
    resources = concat(local.log_arns, [for arn in local.log_arns : "${arn}:*"])
  }
}

data "aws_iam_policy_document" "deploy" {
  source_policy_documents = [data.aws_iam_policy_document.read.json]

  statement {
    actions   = ["s3:PutObject"]
    resources = ["${local.state_arn}/datavault/aws.tfstate"]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.state_arn}/datavault/aws.tfstate.tflock"]
  }
  statement {
    actions   = ["s3:PutBucketCORS", "s3:PutBucketNotification"]
    resources = [local.uploads_arn]
  }
  statement {
    actions   = ["apigateway:PATCH"]
    resources = local.api_arns
  }
  statement {
    actions   = ["lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration"]
    resources = local.lambda_arns
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = local.runtime_roles
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "github" {
  for_each = local.subjects
  name     = "soyacak-${each.key}"
  role     = aws_iam_role.github[each.key].name
  policy   = each.key == "plan" ? data.aws_iam_policy_document.read.json : data.aws_iam_policy_document.deploy.json
}

output "plan_role_arn" {
  value = aws_iam_role.github["plan"].arn
}

output "deploy_role_arn" {
  value = aws_iam_role.github["deploy"].arn
}

