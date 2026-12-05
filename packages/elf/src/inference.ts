import type { Service } from "@non/shared";
import { z } from "zod";
import type { Buyer, Purchase } from "./buyer.js";
import type { Supplier } from "./suppliers.js";

/**
 * One interface for every model an elf can use. The model is a genome gene of the form
 * "<supplier-id>:<model-name>", e.g. "rhizo-inference:nvidia/nemotron-3-super-120b".
 * Output is plain text placed in a typed field; it never chooses recipients or amounts.
 */
export interface Inference {
  readonly model: string;
  readonly supplierId: string;
  complete(
    system: string,
    user: string,
    service: Service,
  ): Promise<{ text: string; purchase: Purchase<unknown> }>;
}

const ChatCompletion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(20_000) }) })).min(1),
});

export function parseModelGene(gene: string): { supplierId: string; model: string } {
  const i = gene.indexOf(":");
  if (i <= 0 || i === gene.length - 1)
    throw new Error(`model gene must be <supplier>:<model>: ${gene}`);
  return { supplierId: gene.slice(0, i), model: gene.slice(i + 1) };
}

/** OpenAI-compatible chat completions sold over x402. */
export class X402ChatInference implements Inference {
  readonly supplierId: string;

  constructor(
    readonly model: string,
    private readonly supplier: Supplier,
    private readonly buyer: Buyer,
    private readonly maxChars = 1200,
    private readonly maxTokens = 256,
  ) {
    if (supplier.provides !== "inference")
      throw new Error(`${supplier.id} does not sell inference`);
    this.supplierId = supplier.id;
  }

  async complete(system: string, user: string, service: Service) {
    const purchase = await this.buyer.buy(
      this.supplier,
      {
        body: {
          model: this.model,
          max_tokens: this.maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
      },
      ChatCompletion,
      { category: "inference", service },
    );
    const text = (purchase.data.choices[0]?.message.content ?? "").trim().slice(0, this.maxChars);
    return { text, purchase };
  }
}
