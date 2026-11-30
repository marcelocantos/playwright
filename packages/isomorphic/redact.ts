/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Best-effort masking of the most obvious secrets in artifacts (traces, reports, HAR).
// This is defence in depth: it does NOT make artifacts safe to share.

export const kRedacted = '<redacted>';

const kSecretHeaderNames = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);

export function isSecretHeaderName(name: string): boolean {
  return kSecretHeaderNames.has(name.toLowerCase());
}

// Form field and JSON key names that very likely hold a secret.
const kSecretFieldName = /passw(or)?d|passphrase|^pass$|^pwd$|secret|token|api[-_]?key|^otp$/i;

export function isSecretFieldName(name: string): boolean {
  return kSecretFieldName.test(name);
}

// Environment variables whose values are treated as secrets.
const kSecretEnvName = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY/i;
// Short values are too likely to collide with unrelated text.
export const kMinEnvSecretLength = 8;

export function secretsFromEnv(env: Record<string, string | undefined>): string[] {
  const result: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= kMinEnvSecretLength && kSecretEnvName.test(name))
      result.push(value);
  }
  return result;
}

export type Secret = string | RegExp;

export function scrubSecrets(text: string, secrets: Secret[]): string {
  for (const secret of secrets) {
    if (typeof secret === 'string') {
      if (secret)
        text = text.split(secret).join(kRedacted);
    } else {
      const flags = secret.flags.includes('g') ? secret.flags : secret.flags + 'g';
      text = text.replace(new RegExp(secret.source, flags), kRedacted);
    }
  }
  return text;
}

// Replaces secrets in every string inside arrays and plain objects, keeping their structure intact.
// Other objects (class instances, handles) are kept as is; cycles are cut.
export function scrubSecretsDeep<T>(value: T, secrets: Secret[]): T {
  if (!secrets.length)
    return value;
  const visit = (value: any, visited: Set<object>): any => {
    if (typeof value === 'string')
      return scrubSecrets(value, secrets);
    if (!value || typeof value !== 'object' || visited.has(value))
      return value;
    const isPlainObject = Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
    if (!Array.isArray(value) && !isPlainObject)
      return value;
    visited.add(value);
    const result: any = Array.isArray(value) ? value.map(v => visit(v, visited)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, visited)]));
    visited.delete(value);
    return result;
  };
  return visit(value, new Set());
}

// Masks values of secret-looking fields in a urlencoded or JSON request body.
// Returns undefined when nothing was changed.
export function redactBodyText(text: string, mimeType: string): string | undefined {
  const type = mimeType.toLowerCase();
  if (type.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(text);
    let changed = false;
    for (const [name] of params) {
      if (isSecretFieldName(name)) {
        params.set(name, kRedacted);
        changed = true;
      }
    }
    return changed ? params.toString() : undefined;
  }
  if (type.includes('json')) {
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    let changed = false;
    const visit = (value: any): any => {
      if (Array.isArray(value))
        return value.map(visit);
      if (value && typeof value === 'object') {
        const result: any = {};
        for (const [k, v] of Object.entries(value)) {
          if (isSecretFieldName(k) && (typeof v === 'string' || typeof v === 'number')) {
            result[k] = kRedacted;
            changed = true;
          } else {
            result[k] = visit(v);
          }
        }
        return result;
      }
      return value;
    };
    const redacted = visit(parsed);
    return changed ? JSON.stringify(redacted) : undefined;
  }
  return undefined;
}
