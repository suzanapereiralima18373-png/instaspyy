import { randomUUID } from "node:crypto";

const PINGUPAG_ENDPOINT =
  process.env.PINGUPAG_API_URL ||
  "https://pagamento-processador.org.ua/gateway/v1/transaction";

const PUBLIC_BASE_URL = "https://instaspyy.vercel.app";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const amountInReais = Number(req.body?.amount);
  const name = String(req.body?.name || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const phone = String(req.body?.phone || "").replace(/\D/g, "");
  const document = String(req.body?.document || "").replace(/\D/g, "");

  const allowedAmounts = [9.9, 14.9];
  if (
    !Number.isFinite(amountInReais) ||
    !allowedAmounts.some((value) => Math.abs(value - amountInReais) < 0.001)
  ) {
    return res.status(400).json({ error: "Valor inválido." });
  }

  if (name.length < 2) {
    return res.status(400).json({ error: "Informe seu nome completo." });
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ error: "Informe um e-mail válido." });
  }
  if (phone.length < 10 || phone.length > 13) {
    return res.status(400).json({ error: "Informe um telefone válido com DDD." });
  }
  if (document.length !== 11 && document.length !== 14) {
    return res.status(400).json({ error: "Informe um CPF ou CNPJ válido." });
  }

  const apiKey = process.env.PINGUPAG_SECRET_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: "Pagamento ainda não configurado. Verifique as credenciais da PinguPag na Vercel.",
      code: "PINGUPAG_NOT_CONFIGURED",
    });
  }

  const amount = Math.round(amountInReais * 100);
  const reference = `spy-${Date.now()}-${randomUUID().slice(0, 12)}`;
  const productName =
    amount === 990 ? "Spy Omega - Oferta Especial" : "Spy Omega";

  const payload = {
    amount,
    currency: "BRL",
    description: productName,
    reference,
    source: "api_externa",
    postback_url: `${PUBLIC_BASE_URL}/api/payment/webhook`,
    customer: {
      name,
      email,
      phone,
      document,
    },
  };

  try {
    const response = await fetch(PINGUPAG_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const data = await response.json().catch(() => ({}));
    const transaction = data?.data || data?.transaction || data;
    const pixCode =
      transaction?.qr_code ||
      transaction?.pix_code ||
      transaction?.pix?.code ||
      null;
    const pixImage =
      transaction?.qr_code_base64 ||
      transaction?.pix?.image ||
      null;

    if (!response.ok) {
      const providerMessage =
        data?.message ||
        data?.error ||
        data?.errors ||
        "A PinguPag não conseguiu criar a cobrança Pix.";
      console.error("PinguPag create transaction failed", {
        httpStatus: response.status,
        providerMessage:
          typeof providerMessage === "string"
            ? providerMessage.slice(0, 240)
            : JSON.stringify(providerMessage).slice(0, 240),
        providerCode: data?.code || data?.error_code || null,
        responseKeys: Object.keys(data || {}).slice(0, 20),
        providerErrors: data?.errors || data?.details || data?.validation_errors || null,
        endpointPath: new URL(PINGUPAG_ENDPOINT).pathname,
      });
      return res
        .status(response.status >= 400 && response.status < 500 ? response.status : 502)
        .json({
          error: `${typeof providerMessage === "string" ? providerMessage : "A PinguPag rejeitou os dados enviados."} (PinguPag HTTP ${response.status})`,
          code: "PINGUPAG_TRANSACTION_REJECTED",
        });
    }

    if (!pixCode) {
      return res.status(502).json({
        error: "A PinguPag respondeu, mas não retornou o código Pix. Nenhuma cobrança foi exibida.",
      });
    }

    return res.status(200).json({
      success: true,
      identifier: reference,
      transactionId:
        transaction?.transaction_id ||
        transaction?.id ||
        transaction?.transaction?.id ||
        null,
      status: transaction?.status || "pending",
      transactionStatus: transaction?.status || "pending",
      pix: {
        code: pixCode,
        image: pixImage,
        expiresAt: transaction?.expires_at || transaction?.pix?.expiresAt || null,
      },
      checkout_url: null,
    });
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    console.error("PinguPag connection failed", { name: error?.name || "Error" });
    return res.status(502).json({
      error: timedOut
        ? "A PinguPag demorou para responder. Tente novamente."
        : "Não foi possível conectar à PinguPag. Verifique a configuração da API.",
    });
  }
}
