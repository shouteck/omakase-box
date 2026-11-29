// K75 scanner, from the 23–24 November 2026 walkthrough (D-2026-11-24-card-is-the-only-board-setting; PF57, PF59): board
// settings must not change the tool's flow. What the tool and agents read from the board are its public facts; an owner's
// board-only settings (payment method, switches, connected accounts, payment methods) must not reach those answers.
// Flagged: a SQL table clause naming an owner-setting table inside a tool-facing board file. Mode: fail (none today).
import { enclosingFunction, functionName, lineOf, parse, short, sorted, ts, visit } from './ast.mjs';

export const id = 'board-setting-in-tool-answer';
export const mode = 'fail';
export const from = 'D-2026-11-24-card-is-the-only-board-setting: board settings that change the tool\'s flow';
/** The board files that answer the tool and agents: the feed, MCP, llms.txt and the agent API. */
export const TOOL_FACING = /^packages\/box-platform\/src\/(feed|mcp|llms|agent-[a-z-]+)\.ts$/;
export const dirs = ['packages/box-platform/src'];
const IDENTIFIER = '(?:"(?:[^"]|"")+"|`(?:[^`]|``)+`|\\[[^\\]]+\\]|[a-z_]\\w*)';
const TABLE = `(?:${IDENTIFIER}\\s*\\.\\s*)?${IDENTIFIER}`;
const SOURCE = `(?:\\(\\s*)*${TABLE}(?:\\s*\\))*(?:\\s+(?:AS\\s+)?${IDENTIFIER})?`;
const SETTINGS = '(?:pay_settings|pay_repositories|stripe_accounts|paypal_accounts|methods)';
const SETTING_SOURCE = `(?:\\(\\s*)*(?:${IDENTIFIER}\\s*\\.\\s*)?(?:${SETTINGS}\\b|"${SETTINGS}"|\`${SETTINGS}\`|\\[${SETTINGS}\\])`;
const TABLE_CLAUSE = '\\b(?:FROM|JOIN|INTO|UPDATE(?:\\s+OR\\s+\\w+)?)\\b\\s*';
const FROM_LIST = `\\bFROM\\b\\s*(?:${SOURCE}\\s*,\\s*)+`;
const SETTING_TABLES = new RegExp(`(?:${TABLE_CLAUSE}|${FROM_LIST})${SETTING_SOURCE}`, 'i');

export function scan(sources) {
  const findings = [];
  for (const source of sources) {
    if (!TOOL_FACING.test(source.file)) continue;
    const sf = parse(source);
    visit(sf, node => {
      if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))) return;
      const text = ts.isTemplateExpression(node) ? node.getText(sf) : node.text;
      const sql = text.replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*/g, ' ');
      if (!SETTING_TABLES.test(sql)) return;
      findings.push({ file: source.file, line: lineOf(node, sf), fn: functionName(enclosingFunction(node), sf), detail: short(text) });
    });
  }
  return sorted(findings);
}
