#!/bin/bash
set -eu
cd "$(dirname "$0")"
d=$(mktemp -d)
trap 'rm -f "$d/ssh"; rmdir "$d"' EXIT
cat >"$d/ssh" <<'STUB'
#!/bin/bash
if [[ " $* " == *" -N "* ]]; then echo "$*"; exit; fi
[[ "$(od -An -tx1 |tr -d ' \n')" == 0000000804d2162f ]] || exit 1
case "$*" in
 *mini*) printf %s "$LAN";;
 *beijing*) printf %s "$CLOUD";;
esac
STUB
chmod +x "$d/ssh"
export SSH_BIN="$d/ssh" MINI_SSH_HOST=mini MINI_SSH_KEY=m BEIJING_SSH_HOST=beijing BEIJING_SSH_KEY=b
LAN=N CLOUD=S bash worker-route.sh | grep -q '127.0.0.1:15432:127.0.0.1:5432 mini'
LAN=X CLOUD=S bash worker-route.sh | grep -q '127.0.0.1:15432:127.0.0.1:15432 beijing'
if LAN=X CLOUD=X bash worker-route.sh 2>/dev/null; then exit 1; fi
echo '3 routes passed'
