"""Fail closed on Terraform drift outside the reviewed Soyacak v2 release.

Do not print plan contents: Terraform plans may contain sensitive values.
For intentional maintenance outside this release allowlist, review the new plan
and update the gate in a separate approved PR rather than bypassing it.
"""
import json
import sys

RELEASE_UPDATES = {
    "aws": {
        "aws_lambda_function.api",
        "aws_lambda_function.worker",
        "aws_s3_bucket_notification.uploads",
    },
    "azure": set(),
}


def verify_plan(plan, platform):
    """Return safe resource-address/action diagnostics; no plan values."""
    allowed = RELEASE_UPDATES[platform]
    if not isinstance(plan, dict) or "resource_changes" not in plan:
        raise ValueError("Missing resource_changes in Terraform plan")
    if not isinstance(plan["resource_changes"], list):
        raise ValueError("Invalid resource_changes in Terraform plan")
    problems = []
    for resource in plan["resource_changes"]:
        if resource.get("mode") == "data":
            continue
        actions = resource.get("change", {}).get("actions")
        address = resource.get("address", "<unknown>")
        if actions == ["no-op"]:
            continue
        if resource.get("mode") != "managed" or actions != ["update"] or address not in allowed:
            problems.append(f"{address}: {actions}")
    return problems


def main():
    try:
        platform = sys.argv[1]
        problems = verify_plan(json.load(sys.stdin), platform)
    except (IndexError, KeyError, ValueError, TypeError):
        print("Release gate could not verify Terraform plan; no apply permitted.", file=sys.stderr)
        return 1
    if problems:
        print("Release gate rejected unexpected planned operations:", file=sys.stderr)
        for problem in problems:
            print(problem, file=sys.stderr)
        return 1
    print(f"Release gate passed ({platform}); only reviewed in-place operations.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
