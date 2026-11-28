const { ElevenLabsClient } = require('@elevenlabs/elevenlabs-js')

async function main() {
  const apiKey = process.env.ELEVENLABS_API_KEY
  if (!apiKey) {
    console.error('Set ELEVENLABS_API_KEY in the server’s .env.local file.')
    process.exitCode = 1
    return
  }

  const client = new ElevenLabsClient({ apiKey })
  const models = await client.models.list()
  console.log(`ElevenLabs connected. Available models: ${models.length}.`)
}

main().catch((error) => {
  const status = Number.isInteger(error?.statusCode) ? ` (HTTP ${error.statusCode})` : ''
  console.error(`ElevenLabs model check failed${status}.`)
  process.exitCode = 1
})
