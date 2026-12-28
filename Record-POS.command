#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p .runtime/recording
echo "TECHM8 · Local training capture. Only the isolated test POS is recorded."
echo "Keep this window open. Press Control-C to stop. Run again to resume."
set -o pipefail
log=.runtime/recording/latest.log
if [[ -e "$log" ]]; then cp "$log" ".runtime/recording/$(date +%Y%m%d-%H%M%S).log"; fi
: > "$log"
for attempt in 1 2 3; do
  if node scripts/pos-training/record.cjs 2>&1 | tee -a "$log"; then break; fi
  if (( attempt == 3 )); then echo "Review the remaining lessons in $log"; exit 1; fi
  echo "Retrying incomplete lessons in 20 seconds..."
  sleep 20
done
echo "Finished. Return to the POS Training page and refresh."
