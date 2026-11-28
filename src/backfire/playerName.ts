const walletLabel = /^0x(?:[\da-f]{40}|[\da-f]{4}(?:\.{3}|\u2026|\u0393\u00c7\u00aa)[\da-f]{4})$/i

export const unnamedPlayer = 'Unnamed player'

export function playerDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.replace(/[<>\p{Cc}]/gu, '').trim()
  if (!name || walletLabel.test(name)) return undefined
  return Array.from(name).slice(0, 64).join('')
}
