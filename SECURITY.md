# Security audit: NyxRune Agent Passport

Audit date: 8 Dec 2026. Scope: the deployed contract
`0xd3a3e3a726881d2eed7e6e49331af16a7de52392` on BNB Chain (source verified,
Sourcify exact match, 21 Nov 2026) and the static frontend served from this
repo (`frontend/`, no backend, no build step, no third party scripts).

The contract is already deployed and immutable, so this audit verifies the
deployed code and the frontend that talks to it. Nothing in this audit
changes the contract.

## Contract findings

Checked against `contracts/AgentPassport.sol` (OpenZeppelin Contracts
v5.0.2, solc 0.8.24).

- Owner powers are minimal. The owner can only call `createPoll`. There is
  no withdraw, no fee, no pause, no upgrade, no mint for other wallets, and
  no way to change the rules or reset another user's state. Verified in
  source: the only owner check is `msg.sender != owner` in `createPoll`.
- No user funds are held. The contract has no payable function and no
  withdraw path, so there is nothing to drain.
- Soulbound badge holds. `approve` and `setApprovalForAll` revert, and
  `_update` reverts on any transfer of an existing token. Only minting
  (from address zero) passes.
- Reentrancy ordering is correct. In `mintBadge`, `badgeMinted` and
  `nextTokenId` are updated before `_safeMint`, so a reentrant call through
  `onERC721Received` hits `AlreadyMinted` and reverts. `checkIn` and `vote`
  make no external calls after state changes; the only external call is the
  read-only `balanceOf` on the constant Agent ID contract in the modifier.
- Input validation. `createPoll` requires 2 to 6 options, question at most
  200 bytes, each option at most 80 bytes, duration 1 hour to 7 days. An
  invalid option partway through the loop reverts the whole transaction, so
  no partial poll is ever stored. `vote` checks poll existence, deadline,
  option range, and one vote per wallet.
- Streak logic. `checkIn` uses `block.timestamp / 86400` (UTC day), allows
  one check-in per day, and resets the streak to 1 after a missed day.
  A wallet that never checked in cannot be blocked by the
  `AlreadyCheckedInToday` check because it is guarded by
  `totalCheckIns != 0`.
- `tokenURI` is safe. It only embeds the numeric token ID into on-chain
  JSON, and `_requireOwned` reverts for tokens that do not exist.
- No finding. No issue above informational severity was found in the
  contract.

Residual notes (informational, accepted):

- The vote deadline is inclusive: a vote at exactly `deadline` still
  succeeds (`block.timestamp > poll.deadline` reverts only after it).
- If the owner key is lost, no new polls can be created. Existing polls,
  check-ins, and badges keep working because they do not depend on the
  owner. Poll creation is the only owner-gated action, and the owner is the
  deployer Agentic wallet.
- The Agent ID gate trusts the SPACE ID Agent ID contract at
  `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`. That address is a constant
  in the contract and cannot be changed.

## Frontend findings

Checked against `frontend/index.html`, `app.js`, `config.js`, `style.css`.

- No `innerHTML` anywhere. All dynamic content (poll questions, options,
  vote counts, addresses, status text) is rendered with `textContent` or
  `createElement`. Poll data comes from the chain and is never parsed as
  HTML, so a malicious poll question cannot inject markup.
- No external scripts, styles, or fonts. The page loads only its own
  files, so there is no supply chain script to compromise.
- `decodePoll` validates on-chain responses before use: string lengths are
  capped (question 200 bytes, options 6), hex is validated, and the votes
  array must match the options length.
- Transactions are fixed. `eth_sendTransaction` is only ever sent to the
  Passport contract address from `config.js`, with value `0x0`. The page
  never asks the wallet to send to an arbitrary address or to sign an
  arbitrary message. Before sending, the code re-checks that the account
  and chain ID still match the ones verified at refresh time.
- No auto-connect. The wallet is only touched after the user clicks
  Connect or Refresh, so installed extensions never pop up on page load.
- External links use `target="_blank"` with `rel="noopener"`. The
  transaction hash shown after sending is validated as a 64 hex character
  hash before it is turned into a BscScan link.
- Security headers (added 8 Dec 2026, `frontend/vercel.json`):
  Content-Security-Policy (`default-src 'self'`, scripts and styles only
  from self, RPC calls only to the two public BSC endpoints listed in
  `config.js`, no frames, no form actions), `X-Content-Type-Options:
  nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy:
  strict-origin-when-cross-origin`, and a restrictive
  `Permissions-Policy`. The inline `style` attribute on the target bar was
  removed so the page complies with its own CSP; bar widths set through
  `element.style` (CSSOM) are not blocked by CSP.
- No secrets in the repo. No private key, seed phrase, API key, or pairing
  code is stored in the frontend or anywhere in this repository.

## What was fixed in this audit (8 Dec 2026)

- Added `frontend/vercel.json` with the security headers above.
- Removed the inline `style` attribute on `#target-fill` (CSP compliance).
- Documented the contract and frontend review in this file.

## Out of scope

- The Binance Agentic Wallet (`baw`) CLI and the Binance app are not
  part of this audit.
- The public BSC RPC endpoints are third party infrastructure; the page
  only uses them for read-only `eth_call` requests and falls back to the
  same-origin `stats.json` snapshot if they fail.
