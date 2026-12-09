#!/usr/bin/env bash
# Assemble the PayLink demo video from the screenshots in demo/shots/.
# Output: demo/paylink-demo.mp4 (1280x800, ~24s, captions burned in, no audio).
# Title + end cards state the recording conditions honestly.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SHOTS="$ROOT/demo/shots"
WORK="$ROOT/demo/video-work"
OUT="$ROOT/demo/paylink-demo.mp4"
FONT="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONTB="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
mkdir -p "$WORK"

# --- caption files -------------------------------------------------------
cat > "$WORK/cap1.txt" <<'EOF'
PayLink — create a stablecoin payment link on Aevum testnet
EOF
cat > "$WORK/cap2.txt" <<'EOF'
An agent types plain language — the server parses it (deterministic, no LLM)
EOF
cat > "$WORK/cap3.txt" <<'EOF'
Invoice created on-chain — a real transaction with a real request ID
EOF
cat > "$WORK/cap4.txt" <<'EOF'
The agent pays from a capped budget — it never holds your keys
EOF
cat > "$WORK/cap5.txt" <<'EOF'
Dashboard: every request, with live status
EOF
cat > "$WORK/cap6.txt" <<'EOF'
The same link now shows Paid — settled in tUSD8
EOF

cat > "$WORK/title.txt" <<'EOF'
PayLink

Stablecoin payment links for humans & AI agents

Aevum Builder Challenge #1 · DoraHacks
Solo entry: Claire Yao

Recorded on a local Aevum-equivalent chain (44005) with test tokens.
Real Aevum testnet deployment is pending faucet funds.
EOF
cat > "$WORK/end.txt" <<'EOF'
PayLink

Code, contracts, docs and testnet proof:
see README.md in the submission repo

Local chain verified end-to-end (22 contract tests, 13-step live flow).
Testnet deployment pending — deployer wallet needs tQDAY + tUSD8.
EOF

# --- title + end cards ----------------------------------------------------
ffmpeg -y -v error -f lavfi -i "color=c=0x0d1526:s=1280x800:d=3" \
  -vf "drawtext=textfile=$WORK/title.txt:fontfile=$FONT:fontsize=30:x=(w-text_w)/2:y=(h-text_h)/2:fontcolor=white:line_spacing=14" \
  -frames:v 90 -c:v libx264 -pix_fmt yuv420p "$WORK/title.mp4"

ffmpeg -y -v error -f lavfi -i "color=c=0x0d1526:s=1280x800:d=4" \
  -vf "drawtext=textfile=$WORK/end.txt:fontfile=$FONT:fontsize=28:x=(w-text_w)/2:y=(h-text_h)/2:fontcolor=white:line_spacing=14" \
  -frames:v 120 -c:v libx264 -pix_fmt yuv420p "$WORK/end.mp4"

# --- captioned shot segments ----------------------------------------------
i=1
for shot in 01-hero 02-agent-parse 03-invoice-created 04-agent-pay 05-my-links 06-pay-detail; do
  ffmpeg -y -v error -loop 1 -i "$SHOTS/$shot.png" \
    -vf "scale=1280:720,pad=1280:800:0:0:color=0x0d1526,drawtext=textfile=$WORK/cap$i.txt:fontfile=$FONT:fontsize=25:x=(w-text_w)/2:y=800-58:fontcolor=white" \
    -t 3 -c:v libx264 -pix_fmt yuv420p "$WORK/seg$i.mp4"
  i=$((i+1))
done

# --- concat ----------------------------------------------------------------
{
  echo "file '$WORK/title.mp4'"
  for n in 1 2 3 4 5 6; do echo "file '$WORK/seg$n.mp4'"; done
  echo "file '$WORK/end.mp4'"
} > "$WORK/concat.txt"
ffmpeg -y -v error -f concat -safe 0 -i "$WORK/concat.txt" \
  -f lavfi -i anullsrc=r=44100:cl=stereo -t 25 -c:v copy -c:a aac -shortest "$OUT"

echo "wrote $OUT"
ffprobe -v error -show_entries format=duration,size -of default=nw=1 "$OUT"
