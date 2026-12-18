declare module 'command-score' {
  export default function commandScore(
    string: string,
    abbreviation: string,
    aliases?: readonly string[],
  ): number
}
