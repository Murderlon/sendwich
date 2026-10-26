import * as fc from "fast-check";
import { expect, it } from "vitest";

import type { KnownType, Magic } from "#protocol";
import { knownTypes, sniff, sniffWindow } from "#protocol";

const encoder = new TextEncoder();

const magicSample = (
  anyOf: readonly (readonly Magic[])[]
): fc.Arbitrary<Uint8Array> =>
  fc
    .tuple(
      fc.constantFrom(...anyOf),
      fc.uint8Array({ maxLength: 96, minLength: sniffWindow })
    )
    .map(([pattern, random]) => {
      const sample = new Uint8Array(random);

      for (const magic of pattern) {
        sample.set(magic.bytes, magic.offset);
      }

      return sample;
    });

const word = fc.stringMatching(/^[a-z0-9 .,:;=/"']{0,24}$/u);

const space = fc.constantFrom(" ", "\n", "\t", "\r\n");

const svgSample = fc
  .tuple(
    fc.boolean(),
    fc.option(word.map((value) => `<?xml version="1.0"${value}?>`)),
    fc.array(
      fc.oneof(
        space,
        word.map((value) => `<!--${value}-->`),
        word.map(
          (value) =>
            `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" [ <!ENTITY a "${value.replaceAll('"', "")}"> ]>`
        )
      ),
      { maxLength: 4 }
    ),
    fc.constantFrom(" ", ">", "/", "\n"),
    word
  )
  .map(([bom, declaration, misc, delimiter, rest]) =>
    encoder.encode(
      `${bom ? "﻿" : ""}${declaration ?? ""}${misc.join("")}<svg${delimiter}${rest}`
    )
  );

const textSample = fc
  .string({
    minLength: 1,
    unit: fc.constantFrom(
      "a",
      "x",
      "0",
      "9",
      " ",
      ".",
      ";",
      "!",
      "-",
      "_",
      "\t",
      "\n",
      "\r",
      "é",
      "ß",
      "日",
      "本",
      "😀"
    ),
  })
  .map((value) => encoder.encode(value));

const sampleOf = (known: KnownType): fc.Arbitrary<Uint8Array> => {
  if (known.signature.kind === "magic") {
    return magicSample(known.signature.anyOf);
  }

  return known.signature.xmlRoot === null ? textSample : svgSample;
};

it("sniffs every registry type's own signature as itself and no other type's signature as it", () => {
  fc.assert(
    fc.property(
      fc
        .constantFrom(...knownTypes)
        .chain((known) => sampleOf(known).map((sample) => ({ known, sample }))),
      ({ known, sample }) => {
        const matches = knownTypes
          .filter(
            (candidate) => sniff(sample, sample.length)?.type === candidate.type
          )
          .map((candidate) => candidate.type);

        expect(matches).toEqual([known.type]);
      }
    ),
    { numRuns: 2000 }
  );
});
