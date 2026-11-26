import { configFrom } from '#config'
import { osascript } from '#send/send'
import { serverFor } from '#serve'

// stdout is the protocol's: everything else this process says goes to stderr, where a client logs it.
await serverFor(configFrom(process.env), osascript).serve(process.stdin, process.stdout)
