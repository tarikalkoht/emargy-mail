# Pairing a phone with the computer

Protocol version 1. Computer: `electron/phones.cjs`, `phoneCrypto.cjs`, `phoneItems.cjs`, `qr.cjs` of the desktop app. Phone: `Pairing.kt`. The two must change together.

## Promises

- Nothing passes through a server. Both devices talk directly on the local network.
- The computer listens only while the pairing window is open or a phone is linked, and answers private addresses only (10/8, 172.16/12, 192.168/16, 169.254/16, loopback, fc00::/7, fe80::/10).
- A code works once, for two minutes, and ends after five wrong tries.
- Nothing moves before a person said "same number" on both screens.
- Microsoft tokens never leave the computer. A phone gets passwords only of accounts that were moved to it.
- Keys, codes and passwords are never written to a log. The activity log holds only: linked, synced, unlinked, password asked for.

## Line

TCP, port 47814 (any free port if that one is taken). Each message is a 4-byte big-endian length and a JSON object. Limits: 8 KB before the line is sealed, 32 MB after.

Sealed frame: `counter (8 bytes) | ciphertext | tag (16 bytes)`, AES-256-GCM, nonce = four zero bytes and the counter, additional data = the counter. Each direction has its own key and counts from 0; any other counter ends the line. So nothing can be repeated, dropped, reordered or sent back.

At most 8 connections at once and 40 a minute per address; 15 seconds for each step of the handshake.

Notation: `pack(a, b, …)` = every field with a 2-byte big-endian length in front (text as UTF-8, numbers as decimal text). `hkdf(secret, salt, info)` = HKDF-SHA256, 32 bytes. Bytes travel as base64url without padding. Public keys are uncompressed P-256 points (65 bytes) and are checked to be on the curve. All comparisons of secrets take constant time.

## The code

Eight letters of `34679ACDEFGHJKMNPQRTWXY` (nothing that looks like something else). The square holds:

`emargy-pair:1?a=<addresses, comma>&p=<port>&s=<one-time secret, 16 bytes>&k=<fingerprint, 16 bytes>&c=<letters>`

fingerprint = first 16 bytes of `SHA256(pack("emargy-key-1", computer's key))`.

When the letters are typed, the phone asks by UDP broadcast (port 47814) `{"emargy":1,"find":"pair"}`. A computer that is waiting answers `{"emargy":1,"port":…}`. Neither says anything about the code or a name. The phone then tries each answer.

## Pairing

| | from | message |
|-|-|-|
| 1 | phone | `{v:1, t:"pair", commit}` commit = `SHA256(pack("emargy-commit-1", phoneKey, phoneNonce))` |
| 2 | computer | `{t:"key", pub, nonce}` The phone compares the fingerprint if it scanned |
| 3 | phone | `{t:"key", pub, nonce, proof, scanned}` The computer checks commit and proof |
| | | sealed from here |
| 4 | computer | `{t:"hi", name, id}` |
| 5 | phone | `{t:"hi", name, id}` id stays the same for an installation, so pairing again replaces the entry |
| | | both show the number |
| 6 | phone | `{t:"same", ok}` |
| 7 | computer | `{t:"same", ok, preview}` after its own user answered (at most two minutes) |
| 8 | phone | `{t:"import", accountIds, texts, rules}` |
| 9 | computer | `{t:"import", now, accounts, items}` The phone is on the computer's list before this leaves |
| 10 | phone | `{t:"done"}` |

A refusal is `{t:"no", code}` with `pair-refused` or `pair-expired`, unsealed, up to step 4.

Keys, with Z = the ECDH result, `secret` = the square's secret (empty when typed):

```
T      = SHA256(pack("emargy-pair-1", commit, computerKey, computerNonce, phoneKey, phoneNonce))
proof  = HMAC(hkdf(Z, T, "proof"), pack(secret, letters))
base   = hkdf(Z | pack(secret, letters), T, "base")
number = first 4 bytes of hkdf(base, T, "number"), mod 10000, four digits
keys   = hkdf(base, T, "phone to computer"), hkdf(base, T, "computer to phone")
link   = hkdf(base, T, "link")          the long-term key
```

Why the number cannot be steered: the phone is bound to its key and random value by step 1 before it sees the computer's, and the computer chooses before it sees the phone's. Somebody in the middle ends up with two different agreements and one guess in 10,000, and every try needs a new code. This matters most for typed letters, which are short enough to be searched by whoever answered the broadcast. A scanned square also names the computer's key, so there the middle is stopped at step 2.

## Later connections

Phone: `{v:1, t:"link", id, pub, nonce}`. Computer: `{t:"key", pub, nonce}`. Then sealed:

```
T    = SHA256(pack("emargy-link-1", id, phoneKey, phoneNonce, computerKey, computerNonce))
base = hkdf(Z | link, T, "base")        keys as above
```

Fresh keys each time: a link key that leaks later does not open recorded traffic. An unknown id gets the same exchange with a random key and learns nothing.

Requests: `list {kinds}` → `{now, name, kinds: {kind: [[id, changedAt, deleted]]}}`; `get {want: {kind: [ids]}}` → `{items}`; `put {items}` → `{times: {kind: {id: changedAt}}}` (0 = refused, the computer keeps its own); `done {changed, name}`; `password {accountId}`; `unlink`; `bye`.

Finding the computer after its address changed: the phone broadcasts `{"emargy":1,"find":"link",nonce,mark}`, the computer answers `{"emargy":1,port,mark}`. mark = first 16 bytes of `HMAC(hkdf(link, "", "find"), pack(role, nonce, port))`, role `phone` (port 0) or `computer`.

## Staying the same

The phone decides. For every item it remembers the change time each side had when both were last the same.

- Changed on one side: copied to the other. Removing is a change.
- Changed on both: the later one wins. The difference between the clocks is taken out with `now`; a tie goes to the computer.
- Not in the computer's list and not marked as removed: left alone.
- Known to one side only as "nothing to tell" (marks): the side that has something to tell sends it.
- Refused by the computer (a project that still has accounts there): the next sync brings the computer's version back.

The computer's database has no change times for these items, so it keeps a journal of keyed fingerprints, looked at every minute and before every exchange. Removed items are remembered for 180 days.

A phone sees reminders only of accounts it has. Its writes go through the same checks as the computer's own windows.

| Switch on the phone | Kinds |
|-|-|
| projects | project |
| signatures | signature, template |
| rules | rule |
| reminders | reminder |
| contacts | contact |
| (always) | mark |

A **mark** is the state of one Resend message (read, star, folder by role, or `gone`: deleted for good). Resend keeps no such state, so each device would otherwise have its own. Its id is the first 32 letters of `base64url(SHA256(address + " " + remote id))`, where the remote id is `in:<id>` or `sent:<id>`. Only the newest 3000 messages, only those that were ever changed, and only of accounts the phone has. A mark for a message the other side has not listed yet waits there until it is. `gone` is final. A computer older than 0.17.2 does not list the kind, and the phone then leaves it out.

Shapes of items and accounts: top of `Pairing.kt` and `phoneItems.cjs`.

In the background the phone tries on Wi-Fi only, at most every 15 minutes, and after misses every 30, 60 and at most 120 minutes.

## Unlinking

From the phone: it forgets at once and tells the computer if it can be reached; if not, the computer still lists it and it must be removed there too.
From the computer: the key stops working at once, open conversations end, and the window lists the accounts whose passwords should be changed if the phone is lost. The old key is kept only to tell that phone it was unlinked. Mail and accounts on the phone stay.
