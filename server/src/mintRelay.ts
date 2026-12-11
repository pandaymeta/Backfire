import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { Contract, FetchRequest, Interface, JsonRpcProvider, Wallet, getAddress, isError, keccak256, type TransactionReceipt } from 'ethers'
import { Pool } from 'pg'
import type { Database } from './repository'
import { findShopItem, shopCollection, shopItems, type ShopItemId, type ShopStatus } from '../../src/backfire/shopCatalog'

const abi = [
  'function items(uint256) view returns (string rarity,uint256 maxSupply,uint256 totalSupply,uint256 price,address beneficiary,string metadata,string contentHash)',
  'function isMintingAllowed() view returns (bool)',
  'function globalMinters(address) view returns (bool)',
  'function itemMinters(uint256,address) view returns (uint256)',
  'function issueTokens(address[],uint256[])',
  'event Issue(address indexed beneficiary,uint256 indexed tokenId,uint256 indexed itemId,uint256 issuedId,address caller)'
]
const iface = new Interface(abi)
const addressPattern = /^0x[0-9a-f]{40}$/
const attemptPattern = /^[a-z0-9-]{1,54}$/

export type MintOrder = { wallet: string; item: ShopItemId; attempt: string; budget: number }
type Job = Omit<MintOrder, 'budget'> & { status: ShopStatus; raw_tx: string | null; tx_hash: string | null }

export class MintQueue {
  constructor(private readonly db: Database) {}

  async setup() {
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS backfire_mints (
        attempt text PRIMARY KEY, wallet text NOT NULL, item integer NOT NULL CHECK (item BETWEEN 0 AND 5),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'minted', 'refunded')),
        raw_tx text, tx_hash text, queued_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await this.db.query("CREATE UNIQUE INDEX IF NOT EXISTS backfire_mints_wallet_item ON backfire_mints (wallet, item) WHERE status <> 'refunded'")
    await this.db.query("CREATE INDEX IF NOT EXISTS backfire_mints_pending ON backfire_mints (queued_at) WHERE status = 'pending'")
  }

  enqueue({ wallet, item, attempt, budget }: MintOrder) {
    return this.db.transaction(async tx => {
      // Serialize all shop debits for this wallet, including across scene instances.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [wallet])
      const existing = await tx.query<Job>(`
        SELECT status FROM backfire_mints WHERE wallet=$1 AND item=$2 AND (attempt=$3 OR status <> 'refunded')
        ORDER BY (attempt=$3) DESC LIMIT 1
      `, [wallet, item, attempt])
      if (existing.rows[0]) return existing.rows[0].status

      const spent = await tx.query<{ item: number }>("SELECT item FROM backfire_mints WHERE wallet=$1 AND status <> 'refunded'", [wallet])
      const committed = spent.rows.reduce((sum, row) => sum + (findShopItem(row.item)?.coins ?? Infinity), 0)
      const price = findShopItem(item)?.coins ?? Infinity
      const status: ShopStatus = committed + price <= budget ? 'pending' : 'refunded'
      const result = await tx.query<Job>(`
        INSERT INTO backfire_mints (attempt, wallet, item, status) VALUES ($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING status
      `, [attempt, wallet, item, status])
      return result.rows[0]?.status
    })
  }

  next(sign: (job: Job) => Promise<{ raw: string; hash: string } | undefined>) {
    return this.db.transaction(async tx => {
      const lock = await tx.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock(137, 65032) AS locked')
      if (!lock.rows[0].locked) return
      // Wait for the already signed mint to settle before signing another nonce.
      const result = await tx.query<Job>(`
        SELECT * FROM backfire_mints WHERE status='pending'
        ORDER BY (raw_tx IS NOT NULL) DESC, queued_at, attempt LIMIT 1 FOR UPDATE
      `)
      const job = result.rows[0]
      if (job && !job.raw_tx) {
        const signed = await sign(job)
        if (!signed) {
          await tx.query("UPDATE backfire_mints SET status='refunded' WHERE attempt=$1", [job.attempt])
          return
        }
        job.raw_tx = signed.raw
        job.tx_hash = signed.hash
        await tx.query('UPDATE backfire_mints SET raw_tx=$2, tx_hash=$3 WHERE attempt=$1', [job.attempt, signed.raw, signed.hash])
      }
      // The caller broadcasts only after this transaction commits.
      return job?.raw_tx && job.tx_hash ? job : undefined
    })
  }

  async settle(job: Job, status: 'minted' | 'refunded') {
    await this.db.query("UPDATE backfire_mints SET status=$2 WHERE attempt=$1 AND tx_hash=$3 AND status='pending'",
      [job.attempt, status, job.tx_hash])
  }
}

function matchedIssue(receipt: TransactionReceipt, order: Job, sender: string) {
  return receipt.status === 1 && receipt.logs.some(log => {
    if (log.address.toLowerCase() !== shopCollection) return false
    try {
      const event = iface.parseLog(log)
      return event?.name === 'Issue' && event.args.beneficiary.toLowerCase() === order.wallet &&
        event.args.itemId === BigInt(order.item) && event.args.caller.toLowerCase() === sender.toLowerCase()
    } catch { return false }
  })
}

async function readOrder(request: IncomingMessage): Promise<MintOrder | undefined> {
  let body = ''
  for await (const chunk of request) {
    body += String(chunk)
    if (body.length > 800) return
  }
  try {
    const order = JSON.parse(body) as MintOrder
    if (typeof order?.attempt === 'string' && attemptPattern.test(order.attempt) &&
        typeof order.wallet === 'string' && addressPattern.test(order.wallet) && findShopItem(order.item) &&
        Number.isSafeInteger(order.budget) && order.budget >= 0) {
      return { wallet: order.wallet, attempt: order.attempt, item: order.item, budget: order.budget }
    }
  } catch { /* A malformed body isn't a purchase order. */ }
}

async function main() {
  const { DATABASE_URL, BACKFIRE_MINT_TOKEN, BACKFIRE_POLYGON_RPC, BACKFIRE_MINTER_KEY } = process.env
  if (!DATABASE_URL || !BACKFIRE_POLYGON_RPC || !BACKFIRE_MINTER_KEY || !BACKFIRE_MINT_TOKEN || BACKFIRE_MINT_TOKEN.length < 32) {
    throw new Error('DATABASE_URL, BACKFIRE_POLYGON_RPC, BACKFIRE_MINTER_KEY and BACKFIRE_MINT_TOKEN are required')
  }
  const rpc = new FetchRequest(BACKFIRE_POLYGON_RPC)
  rpc.timeout = 10_000
  const provider = new JsonRpcProvider(rpc)
  if ((await provider.getNetwork()).chainId !== 137n) throw new Error('The mint RPC must be on Polygon mainnet')
  const signer = new Wallet(BACKFIRE_MINTER_KEY, provider)
  const contract = new Contract(shopCollection, abi, provider)
  const pool = new Pool({ connectionString: DATABASE_URL })
  pool.on('error', () => console.error('[BACKFIRE] Mint database disconnected'))
  const queue = new MintQueue({
    query: (sql, args) => pool.query(sql, args),
    async transaction(work) {
      const connection = await pool.connect()
      try {
        await connection.query('BEGIN')
        const result = await work(connection)
        await connection.query('COMMIT')
        return result
      } catch (error) {
        await connection.query('ROLLBACK')
        throw error
      } finally { connection.release() }
    }
  })
  await queue.setup()

  async function canMint(id: ShopItemId) {
    return await contract.globalMinters(signer.address) || await contract.itemMinters(id, signer.address) > 0n
  }

  async function stock() {
    const [approved, balance, ...entries] = await Promise.all([
      contract.isMintingAllowed(), provider.getBalance(signer.address), ...shopItems.map(async item => {
        const [data, permitted] = await Promise.all([contract.items(item.id), canMint(item.id)])
        return { id: item.id, remaining: Number(data.maxSupply - data.totalSupply),
          total: Number(data.maxSupply), permitted }
      })
    ])
    return { trading: Boolean(approved && balance > 0n && entries.some(row => row.permitted && row.remaining > 0)),
      stock: entries.map(({ id, remaining, total, permitted }) => ({ id, remaining, total, permitted })) }
  }

  let busy = false
  let active: Promise<void> | undefined
  async function work() {
    if (busy) return
    busy = true
    try {
      const job = await queue.next(async order => {
        if (!await contract.isMintingAllowed() || !await canMint(order.item)) return
        const item = await contract.items(order.item)
        if (item.totalSupply >= item.maxSupply) return
        const to = shopCollection
        const data = iface.encodeFunctionData('issueTokens', [[getAddress(order.wallet)], [order.item]])
        const [fees, nonce, balance] = await Promise.all([
          provider.getFeeData(), provider.getTransactionCount(signer.address, 'pending'), provider.getBalance(signer.address)
        ])
        if (!fees.maxFeePerGas || !fees.maxPriorityFeePerGas) throw new Error('Polygon fee quote unavailable')
        if (balance === 0n) return
        let gas: bigint
        try { gas = await provider.estimateGas({ from: signer.address, to, data }) }
        catch (error) {
          // No transaction exists at this point. A definitive contract
          // rejection or lack of funds can safely release the reservation.
          if (isError(error, 'CALL_EXCEPTION') || isError(error, 'INSUFFICIENT_FUNDS')) return
          throw error
        }
        const gasLimit = gas * 125n / 100n
        if (balance < gasLimit * fees.maxFeePerGas) return
        const raw = await signer.signTransaction({ chainId: 137, type: 2, to, data, nonce, gasLimit,
          maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas })
        return { raw, hash: keccak256(raw) }
      })
      if (!job?.tx_hash || !job.raw_tx) return
      const receipt = await provider.getTransactionReceipt(job.tx_hash)
      if (!receipt) {
        // After a dropped response or a restart, rebroadcast exactly the same
        // transaction and nonce. Never create a new mint for a pending order.
        await provider.broadcastTransaction(job.raw_tx).catch(() => {})
        return
      }
      const finalized = await provider.getBlock('finalized')
      if (finalized && receipt.blockNumber <= finalized.number) {
        await queue.settle(job, matchedIssue(receipt, job, signer.address) ? 'minted' : 'refunded')
      }
    } catch { console.error('[BACKFIRE] Mint worker will retry the pending order') }
    finally { busy = false }
  }

  const kick = () => {
    if (active) return
    active = work().finally(() => { active = undefined })
  }
  let stockRequest: ReturnType<typeof stock> | undefined
  let stockTime = 0
  const secret = Buffer.from('Bearer ' + BACKFIRE_MINT_TOKEN)
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'no-store')
    const reply = (code: number, data: object) => response.writeHead(code).end(JSON.stringify(data))
    const header = Buffer.from(request.headers.authorization ?? '')
    if (header.length !== secret.length || !timingSafeEqual(header, secret)) return reply(401, { error: 'Unauthorized' })
    try {
      if (request.method === 'GET' && request.url === '/stock') {
        if (!stockRequest || Date.now() - stockTime >= 4000) {
          stockTime = Date.now()
          stockRequest = stock().catch(error => { stockRequest = undefined; throw error })
        }
        return reply(200, await stockRequest)
      }
      if (request.method !== 'POST' || request.url !== '/mint') return reply(404, { error: 'Unknown route' })
      const order = await readOrder(request)
      if (!order) return reply(400, { error: 'Invalid order' })
      const status = await queue.enqueue(order)
      if (!status) return reply(409, { error: 'Order conflict' })
      if (status === 'pending') kick()
      return reply(200, { status })
    } catch { return reply(503, { error: 'Mint relay unavailable' }) }
  })
  server.requestTimeout = 10000
  server.listen(Number(process.env.PORT || 8742), process.env.HOST || '127.0.0.1', () => {
    console.log('BACKFIRE mint relay listening for authorized scene requests')
  })
  const timer = setInterval(kick, 4000)
  kick()
  async function stop() {
    clearInterval(timer)
    server.close()
    await active
    await pool.end()
    provider.destroy()
  }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
}

if (require.main === module) void main().catch(() => {
  console.error('Could not start the BACKFIRE mint relay. Check the configured RPC, database and credentials.')
  process.exitCode = 1
})
