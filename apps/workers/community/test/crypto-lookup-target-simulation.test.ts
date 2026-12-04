import { expect } from "vitest";
import { base58Encode } from "@templ/chat/solana";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import { cryptoCaseWallets, describeBitcoinPaymentFormat, resolveCryptoLookup } from "../src/crypto-lookup-target";
import type { TeamConversationRecord } from "../src/team-conversations";
import vectors from "./fixtures/bitcoin-bip322-vectors.json";

simulate("uses the public address in the message or a current proof shared in this conversation", random => {
  const address = "0x" + random.text("abcdef0123456789", 40);
  const onchain = vectors[0]!.address;
  for (const q of random.shuffle([
    "Is " + onchain + " the same format as a Lightning invoice?",
    "L'adresse " + onchain + " va dans le même champ que la facture Lightning ?",
    onchain + " はライトニングの請求書と同じ形式ですか？",
  ])) {
    expect(resolveCryptoLookup(q, [])).toEqual({ kind: "none" });
    expect(describeBitcoinPaymentFormat(q)).toContain("[Bitcoin mainnet receiving address for an on-chain payment]");
    expect(describeBitcoinPaymentFormat(q)).not.toContain(onchain);
  }
  for (const q of [onchain, "A shop supports Lightning too. Was the payment received at the same address " + onchain + "?"]) {
    expect(resolveCryptoLookup(q, [])).toMatchObject({ kind: "lookup", chain: "bitcoin", value: onchain });
    expect(describeBitcoinPaymentFormat(q)).toBe(q);
  }
  const other = "0x" + random.text("0123456789abcdef", 40);
  const bitcoin = random.pick(vectors.filter(vector => vector.accept)).address;
  const solana = "11111111111111111111111111111111";
  const record = {
    room: "room:" + CRYPTO_SUPPORT_WORKSPACE,
    sharedVerifiedWallets: [{ network: "evm", address, chainId: 1 }, { network: "solana", address: solana }],
    sharedVerifiedBitcoinWallets: [bitcoin],
  } as TeamConversationRecord;
  const verified = cryptoCaseWallets(record);
  expect(verified).toHaveLength(3);
  const action = { kind: "lookup", subject: "address", chain: "ethereum", value: other, from: "pasted" };
  expect(resolveCryptoLookup("Ethereum activity for " + other, [])).toEqual(action);
  expect(resolveCryptoLookup("Ethereum activity for " + other, verified)).toEqual(action);
  expect(resolveCryptoLookup("check my wallet", verified)).toMatchObject({ kind: "clarify", reason: "choose-wallet" });
  expect(resolveCryptoLookup("What is the balance of my Bitcoin wallet?", verified)).toEqual({
    kind: "lookup", subject: "address", chain: "bitcoin", value: bitcoin, from: "verified",
  });
  expect(resolveCryptoLookup("What is the balance of my Solana wallet?", verified)).toMatchObject({ from: "verified", value: solana });
  expect(resolveCryptoLookup("Qual é o saldo da minha carteira?", verified.slice(0,1))).toMatchObject({ from: "verified", value: address });
  expect(resolveCryptoLookup("what is self custody?", verified)).toEqual({ kind: "none" });
  expect(resolveCryptoLookup("How do I check my wallet balance?", verified)).toEqual({ kind: "none" });
  expect(resolveCryptoLookup("Don't check my balance", verified)).toEqual({ kind: "none" });
  expect(resolveCryptoLookup("Check my wallet", [])).toMatchObject({ kind: "clarify", reason: "need-address" });
  for (const question of random.shuffle([
    "I added my Bitcoin address to BlueWallet. The balance is there but I cannot spend it. What did I miss?",
    "Sur Ethereum, mon portefeuille affiche du WETH, mais pas d’ETH. Pourquoi ne puis-je pas payer les frais avec ce solde ?",
    "The quote on my swap expired. If I get a new quote, have I made two swaps?",
    "I restored my wallet using my recovery words. The balance is empty. Are my coins gone?",
    "My wallet is watch-only and shows the balance. Did I lock myself out?",
    "My Bitcoin transaction shows two outputs. Does that mean I paid twice?",
    "Ma transaction Bitcoin a deux sorties. Ça veut dire deux paiements ?",
    "Só vejo o saldo da minha carteira. Posso gastar sem as chaves?",
    "Mi billetera tiene un saldo en WETH. ¿Puedo pagar las comisiones con él?",
  ])) {
    for (const wallets of [[], verified]) expect(resolveCryptoLookup(question, wallets), question).toEqual({ kind: "none" });
  }
  expect(resolveCryptoLookup("Can I spend this balance? Check my Bitcoin wallet.", verified))
    .toMatchObject({ kind: "lookup", from: "verified", value: bitcoin });
  expect(resolveCryptoLookup("I restored my wallet and it has no balance. Check my wallet on Ethereum.", verified))
    .toMatchObject({ kind: "lookup", from: "verified", value: address });
  expect(resolveCryptoLookup("This transaction shows two outputs: https://mempool.space/tx/" + "1".repeat(64), verified))
    .toMatchObject({ kind: "lookup", from: "pasted", subject: "transaction", chain: "bitcoin" });
  for (const text of random.shuffle([
    "I can see my last transaction. Can you explain what the word nonce means?",
    "My wallet used to show me my balance. Now it just says to import an account. What happened?",
    "I copied my public address into a Bitcoin app. It shows the balance but sending is disabled.",
    "No aplicativo, o saldo da minha carteira aparece depois de colar o endereço. O que falta configurar?",
    "How can you show me how to inspect my wallet balance myself?",
    "¿Cómo puedo consultar mi saldo en el explorador yo misma?",
    "My Ethereum wallet balance is zero on this phone. Could it be the account I selected?",
  ])) expect(resolveCryptoLookup(text, verified), text).toEqual({ kind: "none" });
  for (const text of ["Show me the current balance of my Ethereum wallet", "Muéstrame el saldo actual de mi billetera en Ethereum", "Check my balance on Ethereum", "Verifique meu saldo em Ethereum"]) {
    expect(resolveCryptoLookup(text, verified), text).toMatchObject({ kind: "lookup", from: "verified", value: address });
    expect(resolveCryptoLookup(text, []), text).toMatchObject({ kind: "clarify", reason: "need-address" });
  }
  for (const text of ["my latest transaction", "What did my most recent transaction do?", "Please check the last transaction in that wallet"]) {
    expect(resolveCryptoLookup(text, [verified[0]!]), text).toMatchObject({ kind: "lookup", from: "verified", newestTransaction: true });
  }
  expect(cryptoCaseWallets({ ...record, encryptedCases: true })).toEqual([]);
  expect(cryptoCaseWallets({ ...record, room: "room:neighbor" })).toEqual([]);
  expect(cryptoCaseWallets({ ...record, sharedVerifiedBitcoinWallets: [] }).some(w => w.chain === "bitcoin")).toBe(false);
  expect(resolveCryptoLookup("Look up " + bitcoin, [])).toMatchObject({ from: "pasted", chain: "bitcoin" });
  expect(resolveCryptoLookup("Check " + address + " on Polygon", verified)).toMatchObject({ kind: "clarify", reason: "choose-network" });
  expect(resolveCryptoLookup("Ethereum", [], "Can you check this address " + other + "?")).toEqual(action);
  expect(resolveCryptoLookup("Bitcoin", verified, "Check my wallet")).toMatchObject({ chain: "bitcoin", value: bitcoin });
  expect(resolveCryptoLookup("Ethereum", verified, "What is self-custody?")).toEqual({ kind: "none" });
  expect(resolveCryptoLookup("My wallet balance at 0x123456789abcde", verified.slice(0, 1))).toEqual({ kind: "clarify", reason: "need-address" });
  expect(resolveCryptoLookup("Check my wallet at https://nobody.invalid/address/" + address, verified)).toMatchObject({ kind: "none" });
  const id = random.text("abcdef0123456789",64);
  const missingDeposits = [
    "Envié USDC por Base a un exchange. El explorador dice que la transferencia fue exitosa, pero mi saldo no aparece. ¿Qué compruebo antes de volver a enviar?",
    "My exchange deposit on Base is confirmed but my balance is still zero. What should I check?",
    "My deposit at Coinbase on Base is missing.",
    "Enviei USDC na Base para a corretora. A transferência foi confirmada mas meu saldo não apareceu. O que eu confiro?",
    "Le transfert vers ma plateforme est confirmé, mais mon solde reste à zéro. Que vérifier ?",
    "Die Transaktion an meine Börse ist bestätigt, aber mein Guthaben fehlt. Wie gehe ich vor?",
    "我的交易已确认，交易所还没显示充值。我该检查什么？",
    "My deposit is missing from the exchange, whose help page is https://exchange.example/help. What should I check?",
  ];
  for (const proofs of [[], verified]) {
    for (const message of random.shuffle(missingDeposits)) expect(resolveCryptoLookup(message, proofs), message).toEqual({ kind: "none" });
    expect(resolveCryptoLookup(missingDeposits[0] + " https://basescan.org/tx/0x" + id, proofs))
      .toMatchObject({ kind: "lookup", from: "pasted", chain: "base", subject: "transaction", value: "0x" + id });
    expect(resolveCryptoLookup(missingDeposits[0] + " 0x" + id, proofs)).toMatchObject({ kind: "clarify", reason: "need-explorer" });
    expect(resolveCryptoLookup(missingDeposits[0] + " 0x" + id.slice(0, 40), proofs))
      .toMatchObject({ kind: "lookup", from: "pasted", chain: "base", subject: "address" });
  }
  for (const text of [
    "My deposit to the exchange is missing. Check my deposit on Base.",
    "Mi saldo en Coinbase sigue en cero. Comprueba mi billetera en Base.",
  ]) {
    expect(resolveCryptoLookup(text, []), text).toMatchObject({ kind: "clarify", reason: "need-address" });
    expect(resolveCryptoLookup(text, verified), text).toMatchObject({ kind: "lookup", from: "verified", value: address, chain: "base" });
  }
  expect(resolveCryptoLookup("I use Coinbase Wallet. What is my wallet balance on Base?", verified))
    .toMatchObject({ kind: "lookup", from: "verified", value: address, chain: "base" });
  expect(resolveCryptoLookup("Do not check my wallet. My exchange deposit is missing: https://basescan.org/tx/0x" + id, verified))
    .toEqual({ kind: "none" });

  const signature = base58Encode(Uint8Array.from({ length: 64 }, () => random.int(0, 255)));
  expect(resolveCryptoLookup("https://solscan.io/tx/" + signature, [])).toMatchObject({ subject: "transaction", chain: "solana", value: signature });
  for (const text of [id, "tx 0x" + id, "Bitcoin transaction " + id, "Solana transaction " + signature]) {
    expect(resolveCryptoLookup(text, verified)).toMatchObject({ kind: "clarify", reason: "need-explorer" });
  }
  for (const [chain, link, value, participant] of [
    ["ethereum", "https://etherscan.io/tx/0x" + id, "0x" + id, address],
    ["bitcoin", "https://mempool.space/tx/" + id, id, onchain],
    ["solana", "https://solscan.io/tx/" + signature, signature, solana],
  ] as const) {
    const duplicate = chain === "solana" ? value : value.toUpperCase();
    for (const text of random.shuffle([
      `C’est mon reçu. Destinataire : ${participant}\nTxID : ${duplicate}\n${link}`,
      `What happened to my transfer?\n${link}\nSender: ${participant}`,
      `Hash: ${duplicate}\n${link}\nExplorer: ${link}`,
    ])) {
      expect(resolveCryptoLookup(text, verified)).toMatchObject({ kind: "lookup", subject: "transaction", chain, value });
    }
    expect(resolveCryptoLookup(link + " and a different ID: " + "d".repeat(64), verified).kind).toBe("clarify");
    expect(resolveCryptoLookup("Check my wallet " + participant + " and " + link, verified).kind).toBe("clarify");
  }
  const explorerLink = "https://etherscan.io/tx/0x" + id;
  expect(resolveCryptoLookup(explorerLink + "#eventlog", verified)).toMatchObject({ kind: "lookup", permalink: explorerLink });
  expect(resolveCryptoLookup(explorerLink + "?cluster=devnet", []).kind).not.toBe("lookup");
  expect(resolveCryptoLookup("https://basescan.org/tx/0x" + id + " " + explorerLink, []).kind).toBe("clarify");
  for (const label of random.shuffle(["Lightning payment hash: ", "Hash de paiement Lightning : ", "Lightning, hash de pago: "])) {
    const message = label + id;
    expect(resolveCryptoLookup(message, verified)).toEqual({ kind: "none" });
    expect(resolveCryptoLookup(message + " https://mempool.space/tx/" + id, verified))
      .toMatchObject({ kind: "lookup", chain: "bitcoin", subject: "transaction", value: id });
    expect(resolveCryptoLookup(message + " and another unknown id " + id, verified))
      .toMatchObject({ kind: "clarify", reason: "need-explorer" });
  }
  for (const link of ["https://etherscan.io.bad.example/tx/0x","https://etherscan.io@evil.example/tx/0x","https://mempool.space/testnet/tx/"]) {
    expect(resolveCryptoLookup("Check my transaction " + link + id, verified).kind).not.toBe("lookup");
  }
  expect(resolveCryptoLookup("What happened? https://etherscan.io/tx/0x" + id, [])).toMatchObject({ subject:"transaction", value:"0x"+id, chain:"ethereum" });
  expect(resolveCryptoLookup("https://mempool.space/tx/" + id, [])).toMatchObject({ subject:"transaction", value:id, chain:"bitcoin" });
});

simulate("answers how to recover a wrong-network transfer and asks which network before checking one", random => {
  const address = "0x" + random.text("0123456789abcdef", 40);
  const saved = cryptoCaseWallets({
    room: "room:" + CRYPTO_SUPPORT_WORKSPACE,
    sharedVerifiedWallets: [{ network: "evm", chainId: 1, address }],
  } as TeamConversationRecord);
  const instructions = [
    "I sent USDC from my wallet to an exchange using Base. The deposit page said Ethereum. Both addresses start with 0x. Can I get it back?",
    "My withdrawal from Kraken went to the wrong network. Can I get it back?",
    "My deposit to Binance went to the wrong network. What should I do?",
    "I withdrew USDC from Coinbase on the wrong network. How do I recover it?",
    "My transfer used the wrong network, is my USDC lost?",
    "Enviei USDC pela rede errada para a corretora. Como recupero meu depósito?",
    "Mi depósito llegó por la red equivocada, ¿qué hago con mi transferencia?",
  ];
  const lookups = [
    "Check my deposit on the wrong network",
    "My withdrawal from Kraken went to the wrong network. Can you check it?",
    "Minha retirada foi pela rede errada. Verifique minha carteira",
  ];
  for (const wallets of [[], saved]) {
    for (const text of random.shuffle(instructions)) expect(resolveCryptoLookup(text, wallets), text).toEqual({ kind: "none" });
    // The proof's network is not the one the visitor says was wrong.
    for (const text of random.shuffle(lookups))
      expect(resolveCryptoLookup(text, wallets), text).toEqual({ kind: "clarify", reason: "choose-network" });
  }
  const network = random.pick([["Base", "base"], ["Arbitrum One", "arbitrum"], ["OP Mainnet", "op-mainnet"]] as const);
  const verified = { kind: "lookup", from: "verified", subject: "address", chain: network[1], value: address };
  expect(resolveCryptoLookup(network[0], saved, random.pick(lookups))).toEqual(verified);
  expect(resolveCryptoLookup(`I sent it on the wrong network, check my latest transaction on ${network[0]}`, saved))
    .toEqual({ ...verified, newestTransaction: true });
  expect(resolveCryptoLookup(`Check my wallet transactions on ${network[0]}`, saved)).toEqual(verified);
});

simulate("binds an L2 investigation to the explorer, the visitor's network and this case's public wallet", random => {
  const hash = "0x" + random.text("0123456789abcdef", 64);
  const address = "0x" + random.text("0123456789abcdef", 40);
  const saved = cryptoCaseWallets({
    room: "room:" + CRYPTO_SUPPORT_WORKSPACE,
    sharedVerifiedWallets: [{ network: "evm", chainId: 1, address }],
  } as TeamConversationRecord);
  const cases = [
    { name: "Base", chain: "base", host: "basescan.org" },
    { name: "Arbitrum One", chain: "arbitrum", host: "arbiscan.io" },
    { name: "OP Mainnet", chain: "op-mainnet", host: "optimistic.etherscan.io" },
  ] as const;
  for (const [index, { name, chain, host }] of cases.entries()) {
    const url = `https://${host}/tx/${hash}`;
    expect(resolveCryptoLookup(`Was the ETH sent, and did it cost a fee? ${url}`, saved)).toMatchObject({ kind: "lookup", subject: "transaction", chain });
    expect(resolveCryptoLookup(`I sent this on Ethereum mainnet: ${url}`, saved)).toMatchObject({ kind: "clarify", reason: "choose-network" });
    expect(resolveCryptoLookup(url, saved)).toMatchObject({ kind: "lookup", subject: "transaction", from: "pasted", chain, value: hash, permalink: url });
    expect(resolveCryptoLookup(`Check ${address} on ${name}`, [])).toEqual({ kind: "lookup", subject: "address", from: "pasted", chain, value: address });
    expect(resolveCryptoLookup(`Check my wallet on ${name}`, saved)).toEqual({ kind: "lookup", subject: "address", from: "verified", chain, value: address });
    expect(resolveCryptoLookup(name, [], `Check this address ${address}`)).toMatchObject({ from: "pasted", chain, value: address });
    const other = cases[(index + 1) % cases.length]!;
    expect(resolveCryptoLookup(`Check this transaction on ${other.name}: ${url}`, saved)).toMatchObject({ kind: "clarify", reason: "choose-network" });
    expect(resolveCryptoLookup(`Check ${address} on ${name} or ${other.name}`, saved)).toMatchObject({ kind: "clarify", reason: "choose-network" });
    expect(resolveCryptoLookup(`Check this transaction on ${name}: ${hash}`, saved)).toMatchObject({ kind: "clarify", reason: "need-explorer" });
    expect(resolveCryptoLookup(`https://${host}.example/tx/${hash}`, saved).kind).not.toBe("lookup");
  }
  const verifiedLatest = { kind: "lookup", from: "verified", subject: "address", chain: "base", value: address, newestTransaction: true };
  expect(resolveCryptoLookup("Check the latest transaction in my wallet on Base", saved)).toEqual(verifiedLatest);
  expect(resolveCryptoLookup("The latest one", saved, "Check my wallet activity on Base")).toEqual(verifiedLatest);
  expect(resolveCryptoLookup("The latest one", [], `Check ${address} on Arbitrum`)).toEqual({
    kind: "lookup", from: "pasted", subject: "address", chain: "arbitrum", value: address, newestTransaction: true,
  });
  expect(resolveCryptoLookup("The latest one", saved, "What is an Ethereum transaction?").kind).not.toBe("lookup");
  expect(resolveCryptoLookup("The latest one", [], "Check my wallet activity on Base").kind).not.toBe("lookup");
  expect(resolveCryptoLookup("Check my wallet activity on Base", saved)).not.toHaveProperty("newestTransaction", true);
  const withSolana = [...saved, { chain: "solana" as const, address: "11111111111111111111111111111111" }];
  expect(resolveCryptoLookup("Base", withSolana, "Check my wallet")).toEqual({ kind: "lookup", subject: "address", from: "verified", chain: "base", value: address });
  const twoEvmAddresses = [...saved, { ...saved[0]!, address: "0x" + random.text("0123456789abcdef", 40) }];
  expect(resolveCryptoLookup("Check my wallet on Base", twoEvmAddresses)).toMatchObject({ kind: "clarify", reason: "choose-wallet" });
  expect(resolveCryptoLookup("Base", saved, "What is self-custody?")).toEqual({ kind: "none" });
  expect(resolveCryptoLookup("Check my wallet on Base", [])).toMatchObject({ kind: "clarify", reason: "need-address" });
  for (const name of ["Polygon", "Sepolia", "Arbitrum Nova"]) {
    expect(resolveCryptoLookup(`Check this address ${address} on ${name}`, saved).kind).not.toBe("lookup");
  }
});
