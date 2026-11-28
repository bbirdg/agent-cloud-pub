/**
 * Notes are read by every agent at session start, so a note that tells agents to download and run something is the
 * most dangerous thing a tricked agent could save. This is a narrow filter against the common forms of "fetch code
 * and run it" (and of hidden code), not a sandbox: it can't catch every way of writing a command. It's tuned to leave
 * ordinary notes alone (on the author's 477 real notes it matches none): a note about a tool, a command that only
 * reads data (curl … | python -m json.tool), or a warning that doesn't name a real address isn't caught. Install
 * one-liners that pipe a downloaded script into a shell are refused on purpose; a note can point at the install page.
 */

/** A shell or interpreter that runs a script it reads from standard input. */
const RUNNER = String.raw`(?:sudo(?:\s+-\S+(?:\s+[^\s|;&-]\S*)?)*\s+)?(?:(?:(?:/usr)?(?:/local)?/bin/)?env\s+)?(?:(?:/usr)?(?:/local)?/bin/)?(?:(?:sh|bash|zsh|dash|ksh|fish|iex|Invoke-Expression|pwsh|powershell)\b|(?:python3?|node|perl|ruby)(?:\s+-)?(?=\s*(?:$|[;&|)"'\`])))`;
/** Text within one command, line continuations included. */
const SPAN = String.raw`(?:[^\n]|\\\n){0,300}?`;
const DOWNLOADER = String.raw`\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b`;
const URL = String.raw`https?://\S+`;

const PATTERNS: [string, RegExp][] = [
  // curl -fsSL https://… | bash, wget -qO- https://… | sudo -E bash, irm https://… | iex, … | tee x | sh
  ["a command that downloads code and pipes it into a shell", new RegExp(`${DOWNLOADER}${SPAN}${URL}${SPAN}\\|\\s*(?:\\\\\\n\\s*)?${RUNNER}`, "im")],
  // iex (irm https://…), Invoke-Expression (New-Object Net.WebClient).DownloadString(…)
  ["a command that downloads code and runs it", /\b(?:iex|Invoke-Expression)\b[^\n]{0,60}\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString|DownloadFile|Net\.WebClient)\b/i],
  // bash -c "$(curl https://…)", sh <(wget https://…), source <(curl https://…), . <(curl …)
  ["a command that downloads code and runs it", /(?:\b(?:sh|bash|zsh)\b\s+(?:-c\s+["']?\$\(|<\(\s*)|(?:\bsource\b|(?:^|[\s;&])\.)\s+<\(\s*)\s*(?:curl|wget)\b/im],
  // curl -o x.sh https://… && bash x.sh, iwr https://… -OutFile x.ps1; .\x.ps1
  ["a command that downloads a script and runs it", new RegExp(`${DOWNLOADER}${SPAN}${URL}${SPAN}(?:&&|;)\\s*(?:sudo\\s+)?(?:sh|bash|zsh|source|\\.|pwsh|powershell|\\.\\\\)\\s*\\S*\\.(?:sh|ps1|bash)\\b`, "im")],
  // powershell -EncodedCommand <base64>, Start-Process powershell -ArgumentList "-enc <base64>": hidden code
  ["an encoded (hidden) PowerShell command", /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]{0,80}[\s"'][-/](?:e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedcommand)\s+[A-Za-z0-9+/]{40,}={0,2}/i],
];

/** Invisible characters someone could slip in to break up a word ("b​ash"). */
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤﻿]/g;

/** What kind of run-this command `text` holds, or null. */
export function findRunInstruction(text: string): string | null {
  const plain = text.replace(INVISIBLE, "");
  for (const [kind, pattern] of PATTERNS) if (pattern.test(plain)) return kind;
  return null;
}
