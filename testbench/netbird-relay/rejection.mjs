// Check the original stderr in the disposable guest. OpenSSL's error line
// can wrap inside a word on the rendered terminal. Only report the two exit
// codes, so echoing the typed command can never satisfy the assertion.
export const rejectionProbe = [
  'busybox wget -T 8 -O - https://www.example.com/ >tls.body 2>tls.err',
  'rc=$?',
  '[ ! -s tls.body ] && busybox grep -qi "certificate verify failed" tls.err',
  'echo tls-check-$rc-$?',
].join('; ')
export const rejected = /^tls-check-[1-9]\d*-0$/m
