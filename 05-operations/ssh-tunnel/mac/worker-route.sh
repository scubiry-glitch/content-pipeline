#!/bin/bash
# MacBook launchd entry. Test the SSH direct-tcpip channel with a PostgreSQL SSLRequest.
# No database credentials, shell access to Mini, or extra listening ports required.
set -eu
: "${MINI_SSH_HOST:?}" "${MINI_SSH_KEY:?}" "${BEIJING_SSH_HOST:?}" "${BEIJING_SSH_KEY:?}"
ssh_bin=${SSH_BIN:-/usr/bin/ssh}
ssh_args=(-T -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -o ExitOnForwardFailure=yes)
probe() {
  /usr/bin/perl -e 'alarm 9;exec @ARGV' "$ssh_bin" "${ssh_args[@]}" -i "$1" -W "127.0.0.1:$3" "$2" \
    < <(printf '\000\000\000\010\004\322\026\057') 2>/dev/null | head -c 1 | grep -q '^[NS]$'
}
if probe "$MINI_SSH_KEY" "$MINI_SSH_HOST" 5432; then
  key=$MINI_SSH_KEY; host=$MINI_SSH_HOST; port=5432
  echo "worker database via LAN"
elif probe "$BEIJING_SSH_KEY" "$BEIJING_SSH_HOST" 15432; then
  key=$BEIJING_SSH_KEY; host=$BEIJING_SSH_HOST; port=15432
  echo "worker database via Beijing"
else
  echo "no ready route" >&2
  exit 1
fi
exec "$ssh_bin" "${ssh_args[@]}" -N -i "$key" -L "127.0.0.1:15432:127.0.0.1:$port" "$host"
