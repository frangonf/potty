// Service output is an untrusted byte stream, including partial lines, NULs
// and invalid UTF-8. Never put it in a shell variable or buffer a whole line.
const SEGMENT_BYTES = 64 * 1024

export function logFile(name: string) {
  return '/tmp/potty-' + name + '.log'
}

// Run inside guest BusyBox with $log and the exact command in "$@". The FIFO
// is unlinked before exec. The service keeps the setsid PID and exit status,
// while its reader belongs to the same group for stop and restart. dd blocks
// when idle and writes short reads immediately. EOF preserves the partial file.
export const launchLogged = `
rm -f "$log" "$log.previous" "$log.next" "$log.pipe"
mkfifo "$log.pipe"
setsid /bin/sh -ec '
  log=$1; shift
  set -C
  exec 3>"$log"
  (
    while :; do
      dd bs=4096 count=${SEGMENT_BYTES} iflag=count_bytes status=none >&3
      exec 3>&-
      [ "$(stat -c %s "$log")" = ${SEGMENT_BYTES} ] || exit 0
      ln -fnT "$log" "$log.previous"
      exec 3>"$log.next"
      mv -fT "$log.next" "$log"
    done
  ) <"$log.pipe" &
  exec 3>&-
  set +C
  exec >"$log.pipe" 2>&1
  rm "$log.pipe"
  exec "$@"
' logger "$log" "$@" >/dev/null 2>&1 </dev/null &
pid=$!`

// Capture an offset before fetching history. Read at most one segment
// across both files, then follow by name so a rotation cannot strand a PTY
// on an unlinked file. A fast writer can exceed the retained history.
const history = `
test ! -L "$1" || exit 1
size=$(stat -c %s "$1" 2>/dev/null || echo 0)
test "$size" -le ${SEGMENT_BYTES} || exit 1
{
  if [ "$size" -lt ${SEGMENT_BYTES} ] && [ -f "$1.previous" ] && [ ! -L "$1.previous" ]; then
    tail -c "$((${SEGMENT_BYTES} - size))" "$1.previous"
  fi
  if [ "$size" -gt 0 ] && [ -f "$1" ]; then head -c "$size" "$1"; fi
}`
export const logDiagnostic = history + ' | tail -c 1024'
export const followLog =
  history +
  ` | tail -n 100
exec tail -c "+$((size + 1))" -F "$1" 2>/dev/null`
