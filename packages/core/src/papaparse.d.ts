declare module 'papaparse' {
  export interface ParseError { type: string; code: string; message: string; row?: number }
  export interface ParseResult<T> { data: T; errors: ParseError[] }
  export interface ParseConfig { header?: boolean; skipEmptyLines?: boolean | 'greedy'; dynamicTyping?: boolean; delimitersToGuess?: string[]; delimiter?: string; fastMode?: boolean; newline?: string }
  export function parse<T>(input: string, config?: ParseConfig): ParseResult<T>
  const Papa: { parse: typeof parse }
  export default Papa
}
