// What an app says it understands when it connects (handshake auth
// `features`). An app that has not said "chat-notices" is an older one that
// would draw a notice from the app as an empty message.
export const CHAT_NOTICES_FEATURE = 'chat-notices';

// The room of a Profile's sockets that understand notices from the app.
export const noticesRoom = (profileId: string) => `chat-notices:${profileId}`;
