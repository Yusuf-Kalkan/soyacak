terraform {
  required_version = ">= 1.11.0"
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
  description = "Location of the existing resource group metadata."
  type        = string
  default     = "westeurope"
}

variable "storage_location" {
  description = "Azure region in which the state storage account is provisioned."
  type        = string
  default     = "swedencentral"
}

data "azurerm_client_config" "current" {}

resource "azurerm_resource_group" "state" {
  name     = "datavault-state"
  location = var.location
}

resource "azurerm_storage_account" "state" {
  name                            = "dvtf${substr(sha256(data.azurerm_client_config.current.subscription_id), 0, 16)}"
  resource_group_name             = azurerm_resource_group.state.name
  location                        = var.storage_location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  shared_access_key_enabled       = false
  allow_nested_items_to_be_public = false
  min_tls_version                 = "TLS1_2"

  blob_properties {
    versioning_enabled = true
  }
}

resource "azurerm_storage_container" "state" {
  name                  = "tfstate"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"
}

resource "azurerm_role_assignment" "state_operator" {
  scope                = azurerm_storage_account.state.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = data.azurerm_client_config.current.object_id
}

output "state_storage_account" {
  value = azurerm_storage_account.state.name
}

output "state_container" {
  value = azurerm_storage_container.state.name
}
