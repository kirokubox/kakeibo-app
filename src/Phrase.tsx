import { Fragment } from "react";

/** Safari でも日本語の語の間を改行位置にできるようにする。 */
export function Phrase({ text }: { text: string }) {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: string }) => { segment: (value: string) => Iterable<{ segment: string }> } }).Segmenter;
  if (!Segmenter) return <>{text}</>;
  const parts = Array.from(new Segmenter("ja", { granularity: "word" }).segment(text));
  return <>{parts.map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part.segment}</Fragment>)}</>;
}
