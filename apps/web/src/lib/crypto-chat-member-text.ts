import { redactCryptoMemberText } from "@templ/chat/crypto-member-text";
import { solanaBytesAreKeypair } from "@templ/chat/support-secret-check";

async function browserKeypair(bytes: Uint8Array): Promise<boolean> {
  try {
    return await solanaBytesAreKeypair(bytes);
  } catch {
    const { ed25519 } = await import("@noble/curves/ed25519");
    const publicKey = ed25519.getPublicKey(bytes.subarray(0, 32));
    return publicKey.every((byte, index) => byte === bytes[index + 32]);
  }
}

export function cryptoChatMemberText(text: string): Promise<string> {
  return redactCryptoMemberText(text, browserKeypair);
}
