param([switch] $Publish, [switch] $PushOnly)

$ErrorActionPreference = "Stop"

function Invoke-Checked {
    param([string] $Program)

    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        & $Program @args
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($exitCode -ne 0) {
        throw "$Program failed (exit $exitCode)."
    }
}

function Publish-Source {
    param([string] $Repository)

    if (-not (Test-Path -LiteralPath ".git")) {
        Invoke-Checked git init -b main
        Invoke-Checked git config --local user.name "Yusuf Kalkan"
        Invoke-Checked git config --local user.email "184767817+Yusuf-Kalkan@users.noreply.github.com"
    }
    $expectedUrl = "https://github.com/$Repository.git"
    if ("origin" -notin @(Invoke-Checked git remote)) {
        Invoke-Checked git remote add origin $expectedUrl
    }
    else {
        $remoteUrl = Invoke-Checked git remote get-url origin
        if ($remoteUrl -notin @($expectedUrl, "https://github.com/$Repository", "git@github.com:${Repository}.git")) {
            throw "The local Git origin points to a different repository."
        }
    }
    if ((Invoke-Checked git branch --show-current).Trim() -ne "main") {
        throw "Switch to main before publishing the initial Soyacak commit."
    }

    $sourceFiles = @(
        ".gitignore", ".github/workflows/cloud.yml", "README.md", "scripts/Initialize-Ci.ps1",
        "backend/api.py", "backend/analyze_upload.py", "backend/csv_profile.py",
        "frontend/index.html", "frontend/package.json", "frontend/package-lock.json",
        "frontend/src/main.js", "frontend/src/styles.css", "frontend/public/antalya-example.csv"
    )
    foreach ($stack in @("aws", "aws-state", "aws-oidc", "azure", "azure-state", "azure-oidc")) {
        $sourceFiles += "infra/$stack/main.tf"
        $lockFile = "infra/$stack/.terraform.lock.hcl"
        if (Test-Path -LiteralPath $lockFile) {
            $sourceFiles += $lockFile
        }
    }
    $sourceFiles += "infra/aws/api.tf"

    $foreignFiles = @(Invoke-Checked git ls-files | Where-Object { $_ -notin $sourceFiles })
    if ($foreignFiles.Count -gt 0) {
        throw "Review the unexpected files in the Git index before publishing: $($foreignFiles -join ', ')"
    }

    Invoke-Checked git add -- @sourceFiles
    Invoke-Checked git diff --cached --check
    & git diff --cached --quiet
    if ($LASTEXITCODE -eq 1) {
        Invoke-Checked git commit -m "Set up Soyacak cloud application"
    }
    elseif ($LASTEXITCODE -ne 0) {
        throw "Could not check staged Git changes."
    }
    Invoke-Checked git push -u origin main
}

Push-Location (Join-Path $PSScriptRoot "..")
try {
    $repository = "Yusuf-Kalkan/soyacak"
    if ($PushOnly) {
        Publish-Source -Repository $repository
        return
    }

    $env:AWS_PROFILE = "datavault"
    $env:ARM_SUBSCRIPTION_ID = (Invoke-Checked az account show --query id -o tsv).Trim()
    $tenantId = (Invoke-Checked az account show --query tenantId -o tsv).Trim()
    if ($tenantId -ne "0139da49-1925-4bf8-959f-30ff0b79025d") {
        throw "Switch Azure CLI to the Soyacak tenant before running this script."
    }

    $webAccount = (Invoke-Checked terraform '-chdir=infra/azure' output -raw web_storage_account).Trim()
    if ($Publish) {
        Invoke-Checked gh auth status --hostname github.com
        $env:VITE_GA_MEASUREMENT_ID = "G-Z33R5DCMCV"
        Invoke-Checked npm.cmd --prefix frontend run build
        Invoke-Checked az storage blob upload-batch --account-name $webAccount --destination '$web' --source frontend/dist --auth-mode login --overwrite true --only-show-errors --output none
        try {
            Invoke-Checked az ad app update --id 3e0d6bf8-a4cc-41f1-b4fe-b54db3b1b235 --display-name "Soyacak Web" --only-show-errors
            Invoke-Checked az ad app update --id c26721d1-a28c-41e3-abd1-ff0dbb87c555 --display-name "Soyacak API" --only-show-errors
        }
        catch {
            Write-Warning "The site was updated. An Entra display name could not be changed: $_"
        }
    }

    $awsState = (Invoke-Checked terraform '-chdir=infra/aws-state' output -raw bucket).Trim()
    $uploads = (Invoke-Checked terraform '-chdir=infra/aws' output -raw uploads_bucket).Trim()
    $apiUrl = [Uri](Invoke-Checked terraform '-chdir=infra/aws' output -raw api_url)
    $apiId = $apiUrl.Host.Split(".")[0]
    $account = (Invoke-Checked aws sts get-caller-identity --query Account --output text).Trim()
    $providerArn = "arn:aws:iam::${account}:oidc-provider/token.actions.githubusercontent.com"
    Invoke-Checked terraform '-chdir=infra/aws-oidc' init -input=false "-backend-config=bucket=$awsState" '-backend-config=region=eu-north-1'

    $oidcState = Invoke-Checked terraform '-chdir=infra/aws-oidc' state pull | Out-String
    $manageProvider = $false
    if (-not [string]::IsNullOrWhiteSpace($oidcState)) {
        $savedResources = ($oidcState | ConvertFrom-Json).resources
        $manageProvider = @($savedResources | Where-Object {
            $_.mode -eq "managed" -and $_.type -eq "aws_iam_openid_connect_provider" -and $_.name -eq "github"
        }).Count -gt 0
    }

    $providers = (Invoke-Checked aws iam list-open-id-connect-providers --output json | Out-String) | ConvertFrom-Json
    $reuseProvider = (-not $manageProvider) -and ($providerArn -in $providers.OpenIDConnectProviderList.Arn)
    if ($reuseProvider) {
        $audiencePresent = Invoke-Checked aws iam get-open-id-connect-provider --open-id-connect-provider-arn $providerArn --query "contains(ClientIDList, 'sts.amazonaws.com')" --output json
        if ($audiencePresent -ne "true") {
            throw "The existing GitHub OIDC provider needs the sts.amazonaws.com audience."
        }
    }

    Invoke-Checked terraform '-chdir=infra/aws-oidc' apply "-var=state_bucket=$awsState" "-var=uploads_bucket=$uploads" "-var=api_id=$apiId" "-var=reuse_github_provider=$($reuseProvider.ToString().ToLowerInvariant())"

    $azureState = (Invoke-Checked terraform '-chdir=infra/azure-state' output -raw state_storage_account).Trim()
    $webOperator = (Invoke-Checked az ad signed-in-user show --query id -o tsv).Trim()
    $providerState = (Invoke-Checked az provider show --namespace Microsoft.ManagedIdentity --query registrationState -o tsv).Trim()
    if ($providerState -ne "Registered") {
        Invoke-Checked az provider register --namespace Microsoft.ManagedIdentity --wait --only-show-errors
    }

    Invoke-Checked terraform '-chdir=infra/azure-oidc' init -input=false "-backend-config=storage_account_name=$azureState"
    Invoke-Checked terraform '-chdir=infra/azure-oidc' apply "-var=state_account=$azureState" "-var=web_account=$webAccount"

    $settings = [ordered]@{
        AWS_STATE_BUCKET              = $awsState
        AWS_PLAN_ROLE_ARN             = (Invoke-Checked terraform '-chdir=infra/aws-oidc' output -raw plan_role_arn).Trim()
        AWS_DEPLOY_ROLE_ARN           = (Invoke-Checked terraform '-chdir=infra/aws-oidc' output -raw deploy_role_arn).Trim()
        AZURE_SUBSCRIPTION_ID         = $env:ARM_SUBSCRIPTION_ID
        AZURE_TENANT_ID               = $tenantId
        AZURE_STATE_STORAGE_ACCOUNT   = $azureState
        AZURE_WEB_OPERATOR_OBJECT_ID  = $webOperator
        AZURE_PLAN_CLIENT_ID          = (Invoke-Checked terraform '-chdir=infra/azure-oidc' output -raw plan_client_id).Trim()
        AZURE_DEPLOY_CLIENT_ID        = (Invoke-Checked terraform '-chdir=infra/azure-oidc' output -raw deploy_client_id).Trim()
        GA_MEASUREMENT_ID             = "G-Z33R5DCMCV"
    }
    $settings.GetEnumerator() | Format-Table Name, Value -AutoSize -Wrap

    if ($Publish) {
        foreach ($item in $settings.GetEnumerator()) {
            Invoke-Checked gh variable set $item.Key --repo $repository --body $item.Value
        }

        Publish-Source -Repository $repository
    }
}
finally {
    Pop-Location
}
