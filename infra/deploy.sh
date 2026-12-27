#!/bin/sh
# Deploys to AWS. Needs Docker running, `aws login`, and OPENROUTER_API_KEY in ../.env.
# GROQ_API_KEY and GEMINI_API_KEY are used too when they are set there.
#   ./deploy.sh                  two instances with Valkey
#   ./deploy.sh -c instances=1   cheaper: one instance, no Valkey
set -eu
cd "$(dirname "$0")"
REGION=${REGION:-ap-south-1}
key() { sed -n "s/^$1=//p" ../.env; }
[ -n "$(key OPENROUTER_API_KEY)" ] || { echo "Set OPENROUTER_API_KEY in .env first" >&2; exit 1; }
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

# Passed in a private file so the keys do not show up in the process list.
INPUT=$(mktemp)
trap 'rm -f "$INPUT"' EXIT
EXTRA=
for NAME in OPENROUTER_API_KEY GROQ_API_KEY GEMINI_API_KEY; do
  VALUE=$(key "$NAME")
  [ -n "$VALUE" ] || continue
  PARAMETER=/krikbuzz/$(echo "$NAME" | tr 'A-Z_' 'a-z-')
  printf '{"Name":"%s","Type":"SecureString","Overwrite":true,"Value":"%s"}' "$PARAMETER" "$VALUE" >"$INPUT"
  aws ssm put-parameter --region "$REGION" --cli-input-json "file://$INPUT" >/dev/null
  [ "$NAME" = OPENROUTER_API_KEY ] || EXTRA="${EXTRA:+$EXTRA,}$NAME"
done
rm -f "$INPUT"

npx cdk bootstrap "aws://$ACCOUNT/$REGION" -c region="$REGION"
npx cdk deploy KrikbuzzLive -c region="$REGION" -c llmKeys="$EXTRA" --require-approval never --outputs-file cdk.out/outputs.json "$@"
