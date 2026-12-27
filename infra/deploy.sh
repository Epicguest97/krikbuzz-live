#!/bin/sh
# Deploys to AWS. Needs Docker running, `aws login`, and OPENROUTER_API_KEY in ../.env.
#   ./deploy.sh                  two instances with Valkey
#   ./deploy.sh -c instances=1   cheaper: one instance, no Valkey
set -eu
cd "$(dirname "$0")"
REGION=${REGION:-ap-south-1}
KEY=$(sed -n 's/^OPENROUTER_API_KEY=//p' ../.env)
[ -n "$KEY" ] || { echo "Set OPENROUTER_API_KEY in .env first" >&2; exit 1; }
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

# Passed in a private file so the key does not show up in the process list.
INPUT=$(mktemp)
trap 'rm -f "$INPUT"' EXIT
printf '{"Name":"/krikbuzz/openrouter-api-key","Type":"SecureString","Overwrite":true,"Value":"%s"}' "$KEY" >"$INPUT"
aws ssm put-parameter --region "$REGION" --cli-input-json "file://$INPUT" >/dev/null
rm -f "$INPUT"

npx cdk bootstrap "aws://$ACCOUNT/$REGION" -c region="$REGION"
npx cdk deploy KrikbuzzLive -c region="$REGION" --require-approval never --outputs-file cdk.out/outputs.json "$@"
