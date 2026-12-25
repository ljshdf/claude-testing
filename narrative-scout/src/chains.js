// One row per chain we name. caip = pump.fun's chain_id; goplus = GoPlus chain id
// (absent where GoPlus answers "main chain is not supported"); honeypot = covered by Honeypot.is.
const CHAINS = {
  solana: { label: 'Solana', caip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' },
  ethereum: { label: 'Ethereum', caip: 'eip155:1', goplus: '1', honeypot: '1' },
  base: { label: 'Base', caip: 'eip155:8453', goplus: '8453', honeypot: '8453' },
  bsc: { label: 'BNB Chain', caip: 'eip155:56', goplus: '56', honeypot: '56' },
  robinhood: { label: 'Robinhood Chain', caip: 'eip155:4663', goplus: '4663' },
  ink: { label: 'Ink', caip: 'eip155:57073' },
  hyperevm: { label: 'HyperEVM', caip: 'eip155:999' },
  arc: { label: 'Arc', caip: 'eip155:5042', goplus: '5042' },
  elysium: { label: 'Elysium', caip: 'eip155:99901' },
  arbitrum: { label: 'Arbitrum', caip: 'eip155:42161', goplus: '42161' },
  polygon: { label: 'Polygon', caip: 'eip155:137', goplus: '137' },
  avalanche: { label: 'Avalanche', caip: 'eip155:43114', goplus: '43114' },
  abstract: { label: 'Abstract', caip: 'eip155:2741', goplus: '2741' },
};
const byCaip = Object.fromEntries(Object.entries(CHAINS).map(([id, c]) => [c.caip, id]));

export const chainInfo = (id) => CHAINS[id] ?? { label: id };
export const chainFromCaip = (caip) => byCaip[caip] ?? caip;
/** EVM addresses are case-insensitive, Solana's are not. */
export const tokenKey = (chain, address) => `${chain}:${address.startsWith('0x') ? address.toLowerCase() : address}`;
