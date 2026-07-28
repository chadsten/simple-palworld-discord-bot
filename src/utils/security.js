/**
 * Security utilities for input validation and sanitization
 * Prevents command injection and information disclosure vulnerabilities
 */

import { resolve, parse, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Validates Windows service names against strict whitelist criteria
 * Service names must contain only alphanumeric characters, hyphens, and underscores
 * @param {string} serviceName - The service name to validate
 * @returns {boolean} true if service name is valid, false otherwise
 * @throws {Error} If service name fails validation with specific reason
 */
export function validateServiceName(serviceName) {
  if (typeof serviceName !== 'string') {
    throw new Error('Service name must be a string');
  }
  
  if (serviceName.length === 0 || serviceName.length > 256) {
    throw new Error('Service name must be between 1 and 256 characters');
  }
  
  // Windows service names: alphanumeric, hyphens, underscores only
  const validPattern = /^[a-zA-Z0-9_-]+$/;
  if (!validPattern.test(serviceName)) {
    throw new Error('Service name contains invalid characters');
  }
  
  // Prevent reserved names and suspicious patterns
  const reservedNames = ['con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'];
  if (reservedNames.includes(serviceName.toLowerCase())) {
    throw new Error('Service name uses reserved system name');
  }
  
  return true;
}

/**
 * Validates and parses start command to prevent command injection
 * Ensures executable exists and arguments are safely structured
 * @param {string} startCommand - The command string to validate
 * @returns {Object} Object with {executable: string, args: string[]} if valid
 * @throws {Error} If command fails validation with specific reason
 */
export function validateStartCommand(startCommand) {
  if (typeof startCommand !== 'string') {
    throw new Error('Start command must be a string');
  }
  
  if (startCommand.length === 0 || startCommand.length > 2048) {
    throw new Error('Start command must be between 1 and 2048 characters');
  }
  
  // Parse command into executable and arguments
  // Simple space-based parsing with quote support
  const parts = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';
  
  for (let i = 0; i < startCommand.length; i++) {
    const char = startCommand[i];
    
    if ((char === '"' || char === "'") && !inQuotes) {
      inQuotes = true;
      quoteChar = char;
    } else if (char === quoteChar && inQuotes) {
      inQuotes = false;
      quoteChar = '';
    } else if (char === ' ' && !inQuotes) {
      if (current.length > 0) {
        parts.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  
  if (current.length > 0) {
    parts.push(current);
  }
  
  if (parts.length === 0) {
    throw new Error('Start command is empty after parsing');
  }
  
  const executable = parts[0];
  const args = parts.slice(1);
  
  // Validate executable path
  validateExecutablePath(executable);
  
  // Validate arguments don't contain dangerous patterns
  for (const arg of args) {
    validateCommandArgument(arg);
  }
  
  return { executable, args };
}

/**
 * Validates executable path for security and existence
 * @param {string} executablePath - Path to executable
 * @throws {Error} If path is invalid or dangerous
 */
function validateExecutablePath(executablePath) {
  if (typeof executablePath !== 'string') {
    throw new Error('Executable path must be a string');
  }
  
  if (executablePath.length === 0 || executablePath.length > 260) {
    throw new Error('Executable path must be between 1 and 260 characters');
  }
  
  // Prevent dangerous characters and patterns. Parentheses are deliberately NOT
  // rejected: they are legal and common in Windows paths ("C:\Program Files
  // (x86)\..."), and the path never reaches a shell - it is embedded as a quoted
  // token in the generated `cmd /c "..."` line. Arguments keep the stricter set.
  const dangerousPatterns = [
    /[<>"|*?]/,           // Windows dangerous chars
    /\.\./,               // Directory traversal
    /[;&|`$]/,            // Shell injection chars
    /\b(cmd|powershell|bash|sh)\b|\/bin\/(sh|bash)/i,  // Shell executables
    /\s*(-|\/)(c|command|exec)\s+/i,       // Shell command flags
  ];
  
  for (const pattern of dangerousPatterns) {
    if (pattern.test(executablePath)) {
      throw new Error('Executable path contains dangerous characters or patterns');
    }
  }
  
  // Normalize and validate path
  let normalizedPath;
  try {
    normalizedPath = isAbsolute(executablePath) ? resolve(executablePath) : executablePath;
  } catch {
    throw new Error('Executable path cannot be normalized');
  }
  
  // For relative paths, only allow simple filenames
  if (!isAbsolute(executablePath)) {
    const parsed = parse(executablePath);
    if (parsed.dir) {
      throw new Error('Relative executable path cannot contain directory components');
    }
  }
  
  // Check if executable exists (for absolute paths)
  if (isAbsolute(normalizedPath) && !existsSync(normalizedPath)) {
    throw new Error('Executable file does not exist');
  }
}

/**
 * Validates individual command arguments
 * @param {string} arg - Command argument to validate
 * @throws {Error} If argument contains dangerous patterns
 */
export function validateCommandArgument(arg) {
  if (typeof arg !== 'string') {
    throw new Error('Command argument must be a string');
  }

  if (arg.length > 1024) {
    throw new Error('Command argument too long');
  }

  // Prevent shell injection patterns in arguments. The literal double quote is
  // rejected because each arg is embedded as a single-quoted token inside the
  // generated `cmd /c "..."` line; an embedded " would break out of that quoting.
  // A legitimate Palworld server argument never contains a literal double quote.
  const dangerousPatterns = [
    /[;&|`$()"]/,         // Shell metacharacters and the quote that breaks cmd quoting
    // eslint-disable-next-line no-control-regex -- matching control characters is exactly what this validator exists to do
    /[\x00-\x1f]/,        // Control chars (CR/LF/tab) that could inject new tokens/lines
    /\s*(-|\/)(c|command|exec)\s+/i,  // Command execution flags
    /\$\{.*\}/,           // Variable expansion
    /`.*`/,               // Command substitution
    /\$\(.*\)/,           // Command substitution
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(arg)) {
      throw new Error('Command argument contains dangerous patterns');
    }
  }
}

/**
 * Validates an operator-supplied working directory (START_CWD) before it is
 * embedded into the generated launch VBScript. The VBS is line-based (joined by
 * CR/LF) and only doubles embedded double quotes, so a control character in the
 * path could inject additional VBScript lines that wscript would execute. This
 * rejects any control character and the shell metacharacters the other
 * validators block, so the value can be embedded as a single quoted literal.
 * @param {string} cwd - The working directory path to validate
 * @returns {string} The trimmed, validated path
 * @throws {Error} If the path is not a string, is empty, or contains dangerous characters
 */
export function validateWorkingDirectory(cwd) {
  if (typeof cwd !== 'string') {
    throw new Error('Working directory must be a string');
  }

  const trimmed = cwd.trim();

  if (trimmed.length === 0 || trimmed.length > 260) {
    throw new Error('Working directory must be between 1 and 260 characters');
  }

  // Reject control chars (CR/LF/tab/etc.) that would inject VBScript lines, and
  // the shell metacharacters the other validators block. The double quote is
  // included because the path is embedded as a double-quoted VBScript literal.
  // Parentheses are allowed for the same reason as in validateExecutablePath:
  // they are legal in Windows paths and carry no meaning in a VBScript literal.
  const dangerousPatterns = [
    // eslint-disable-next-line no-control-regex -- matching control characters is exactly what this validator exists to do
    /[\x00-\x1f]/,        // Control characters (newline/CR/tab/etc.)
    /[;&|`$"<>|*?]/,      // Shell metacharacters and Windows-invalid path chars
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(trimmed)) {
      throw new Error('Working directory contains dangerous characters');
    }
  }

  return trimmed;
}

/**
 * Sanitizes error messages to prevent information disclosure
 * Removes file paths, credentials, and other sensitive information
 * @param {Error|string} error - Error object or message to sanitize
 * @returns {string} Sanitized error message safe for user display
 */
export function sanitizeErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error);
  
  // Remove file system paths (Windows and Unix style)
  message = message.replace(/[A-Za-z]:\\[^\s<>"|?*\n\r]+/g, '[PATH_REMOVED]');
  message = message.replace(/\/[^\s<>"|?*\n\r]+/g, '[PATH_REMOVED]');
  
  // Remove potential credentials (basic patterns)
  message = message.replace(/password[=:]\s*[^\s\n\r]+/gi, 'password=[REDACTED]');
  message = message.replace(/token[=:]\s*[^\s\n\r]+/gi, 'token=[REDACTED]');
  message = message.replace(/key[=:]\s*[^\s\n\r]+/gi, 'key=[REDACTED]');
  message = message.replace(/auth[=:]\s*[^\s\n\r]+/gi, 'auth=[REDACTED]');
  
  // Remove environment variable values
  // The leading $ is written $$ in the replacement so it survives as a literal
  message = message.replace(/\$([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[^\s\n\r]+/g, '$$$1=[REDACTED]');
  message = message.replace(/%[A-Za-z_][A-Za-z0-9_]*%/g, '[ENV_VAR]');
  
  // Remove IP addresses and ports
  message = message.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP_ADDRESS]');
  
  // Remove URLs with credentials
  message = message.replace(/https?:\/\/[^@\s]+:[^@\s]+@[^\s]+/g, '[URL_WITH_CREDENTIALS]');
  
  // Remove Windows service names from error context (to prevent enumeration)
  message = message.replace(/service\s+['"]([^'"]+)['"]/gi, 'service [SERVICE_NAME]');
  
  // Generic cleanup
  message = message.replace(/\s+/g, ' ').trim();
  
  // Standardize common error messages
  const sanitizedPatterns = [
    { pattern: /cannot find .* file/i, replacement: 'Required file not found' },
    { pattern: /access.* denied/i, replacement: 'Access denied' },
    { pattern: /permission.* denied/i, replacement: 'Permission denied' },
    { pattern: /network.* unreachable/i, replacement: 'Network connection failed' },
    { pattern: /connection.* refused/i, replacement: 'Connection refused' },
    { pattern: /timeout.* occurred/i, replacement: 'Operation timeout' },
  ];
  
  for (const { pattern, replacement } of sanitizedPatterns) {
    if (pattern.test(message)) {
      message = replacement;
      break;
    }
  }

  return message;
}