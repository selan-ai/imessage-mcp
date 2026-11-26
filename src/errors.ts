/** Every failure a tool answers with: its message is what the person or the agent reads, so it says what to do. */
export class ToolError extends Error {
  override name = 'ToolError'
}

/** The arguments a tool was sent are not the shape it lists. */
export class ArgumentError extends ToolError {
  override name = 'ArgumentError'
}

/** Messages' database cannot be opened: almost always Full Disk Access missing for the app running this server. */
export class NoAccessError extends ToolError {
  override name = 'NoAccessError'
}

/** A chat, person, message or attachment that this Mac's Messages does not hold. */
export class NotFoundError extends ToolError {
  override name = 'NotFoundError'
}

/** A conversation asked for by a name that fits more than one. */
export class AmbiguousError extends ToolError {
  override name = 'AmbiguousError'
}

/** A send the person declined, or one this server may not make. */
export class SendRefusedError extends ToolError {
  override name = 'SendRefusedError'
}

/** Messages.app or sips failing a command this server ran. */
export class CommandError extends ToolError {
  override name = 'CommandError'
}
