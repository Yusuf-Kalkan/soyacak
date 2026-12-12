terraform {
  required_version = ">= 1.11.0"
  backend "azurerm" {
    use_azuread_auth = true
    container_name   = "tfstate"
    key              = "datavault/azure-oidc.tfstate"
  }

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}

  resource_provider_registrations = "none"
  storage_use_azuread             = true
}

variable "state_account" {
  type = string
}

variable "web_account" {
  type = string
}

data "azurerm_resource_group" "state" {
  name = "datavault-state"
}

data "azurerm_resource_group" "web" {
  name = "datavault-web"
}

locals {
  repo = "repo:Yusuf-Kalkan@184767817/soyacak@1494248602"
  subjects = {
    plan   = "${local.repo}:pull_request"
    deploy = "${local.repo}:ref:refs/heads/main"
  }
  state_scope = "${data.azurerm_resource_group.state.id}/providers/Microsoft.Storage/storageAccounts/${var.state_account}/blobServices/default/containers/tfstate"
  web_scope   = "${data.azurerm_resource_group.web.id}/providers/Microsoft.Storage/storageAccounts/${var.web_account}"
}

resource "azurerm_user_assigned_identity" "github" {
  for_each            = local.subjects
  name                = "soyacak-github-${each.key}"
  resource_group_name = data.azurerm_resource_group.state.name
  location            = data.azurerm_resource_group.web.location
}

resource "azurerm_federated_identity_credential" "github" {
  for_each            = local.subjects
  name                = "github-${each.key}"
  resource_group_name = data.azurerm_resource_group.state.name
  parent_id           = azurerm_user_assigned_identity.github[each.key].id
  audience            = ["api://AzureADTokenExchange"]
  issuer              = "https://token.actions.githubusercontent.com"
  subject             = each.value
}

resource "azurerm_role_assignment" "state" {
  for_each                         = local.subjects
  scope                            = local.state_scope
  role_definition_name             = each.key == "plan" ? "Storage Blob Data Reader" : "Storage Blob Data Contributor"
  principal_id                     = azurerm_user_assigned_identity.github[each.key].principal_id
  skip_service_principal_aad_check = true
}

resource "azurerm_role_assignment" "management" {
  for_each                         = local.subjects
  scope                            = data.azurerm_resource_group.web.id
  role_definition_name             = each.key == "plan" ? "Reader" : "Contributor"
  principal_id                     = azurerm_user_assigned_identity.github[each.key].principal_id
  skip_service_principal_aad_check = true
}

resource "azurerm_role_assignment" "site" {
  for_each                         = local.subjects
  scope                            = local.web_scope
  role_definition_name             = each.key == "plan" ? "Storage Blob Data Reader" : "Storage Blob Data Contributor"
  principal_id                     = azurerm_user_assigned_identity.github[each.key].principal_id
  skip_service_principal_aad_check = true
}

output "plan_client_id" {
  value = azurerm_user_assigned_identity.github["plan"].client_id
}

output "deploy_client_id" {
  value = azurerm_user_assigned_identity.github["deploy"].client_id
}
