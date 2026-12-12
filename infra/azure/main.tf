terraform {
  required_version = ">= 1.11.0"
  backend "azurerm" {
    use_azuread_auth = true
    container_name   = "tfstate"
    key              = "datavault/azure.tfstate"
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

variable "location" {
  type    = string
  default = "swedencentral"
}

variable "web_operator_object_id" {
  description = "Entra object ID granted access to publish the static web files."
  type        = string
}

data "azurerm_client_config" "current" {}

resource "azurerm_resource_group" "web" {
  name     = "datavault-web"
  location = var.location
  tags     = { Project = "DataVault" }
}

resource "azurerm_storage_account" "web" {
  name                            = "dvweb${substr(sha256(data.azurerm_client_config.current.subscription_id), 0, 16)}"
  resource_group_name             = azurerm_resource_group.web.name
  location                        = azurerm_resource_group.web.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  shared_access_key_enabled       = false
  allow_nested_items_to_be_public = false
  min_tls_version                 = "TLS1_2"
  tags                            = { Project = "DataVault" }
}

resource "azurerm_role_assignment" "web_operator" {
  scope                = azurerm_storage_account.web.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = var.web_operator_object_id
}

resource "azurerm_storage_account_static_website" "web" {
  storage_account_id = azurerm_storage_account.web.id
  index_document     = "index.html"

  depends_on = [azurerm_role_assignment.web_operator]
}

output "web_url" {
  value = azurerm_storage_account.web.primary_web_endpoint
}

output "web_storage_account" {
  value = azurerm_storage_account.web.name
}
