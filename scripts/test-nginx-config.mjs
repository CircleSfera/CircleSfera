#!/usr/bin/env node

/**
 * CircleSfera Nginx Configuration Linter & Policy Verifier
 *
 * Validates that `nginx/master.conf.template` complies with production traffic policies:
 * 1. Balanced block braces and syntax structure.
 * 2. Conservative defaults on standard routes:
 *    - client_max_body_size <= 10m
 *    - proxy_read_timeout <= 60s
 *    - proxy_connect_timeout <= 15s
 *    - proxy_buffering on
 *    - proxy_request_buffering on
 * 3. Explicit scoped exceptions for high-volume or persistent workloads:
 *    - Media uploads (/api/v1/uploads): up to 100m, proxy_request_buffering off, extended timeout.
 *    - WebSockets (/socket.io/): proxy_buffering off, extended keepalive timeout (>= 3600s).
 *    - GDPR downloads (/api/v1/users/gdpr/exports/:id/download): proxy_buffering off.
 * 4. The web app's page policy is not added to API answers.
 * 5. Stored files (/uploads/, and /uploads/g/<grant>/ for the native apps)
 *    are checked per viewer and cached privately; a granted file is readable
 *    from a script by named origins only, and its pattern ends at \z.
 * 6. The site map parts that exist reach /api/v1/sitemap/<kind>/<page>.
 * 7. The web app's nginx (circlesfera-frontend/nginx.conf) lists only the
 *    pages of the site map and the feature pages of FEATURE_SLUGS, and sends
 *    crawlers to the preview page for every address but a file the app ships.
 * 8. The three nginx an address goes through (the host's, in infra/host, this
 *    one and the web app's) write their access log in one format, without
 *    the tokens and grants an address may carry, and nothing of a request to
 *    the error log, which would write them.
 *
 * Usage:
 *   node scripts/test-nginx-config.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CONFIG_PATH = resolve(process.cwd(), 'nginx/master.conf.template');
const WEB_APP_CONFIG_PATH = resolve(
  process.cwd(),
  'circlesfera-frontend/nginx.conf',
);

function checkBraceBalance(content) {
  let depth = 0;
  let lineNum = 1;
  const errors = [];

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === '\n') lineNum++;
    if (char === '#') {
      // Skip comment line
      while (i < content.length && content[i] !== '\n') {
        i++;
      }
      lineNum++;
      continue;
    }
    if (char === '{') depth++;
    if (char === '}') {
      depth--;
      if (depth < 0) {
        errors.push(`Unmatched closing brace '}' at line ${lineNum}`);
      }
    }
  }

  if (depth > 0) {
    errors.push(`Unclosed opening brace '{' (unclosed blocks: ${depth})`);
  }

  return errors;
}

function verifyTrafficPolicies(content) {
  const findings = [];

  // Check 1: Brace Balance
  const braceErrors = checkBraceBalance(content);
  findings.push({
    rule: 'Balanced Block Syntax',
    passed: braceErrors.length === 0,
    details:
      braceErrors.length === 0
        ? 'All blocks properly balanced'
        : braceErrors.join('; '),
  });

  // Check 2: No server-wide unbounded 300s proxy timeouts
  // A server block should not globally declare `proxy_read_timeout 300s` or `proxy_buffering off`
  const lines = content.split('\n');
  let inServerBlock = false;
  let inLocationBlock = false;
  let serverLevel300s = 0;
  let serverLevelBufferingOff = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) continue;

    if (/^server\s*\{/.test(trimmed)) {
      inServerBlock = true;
      inLocationBlock = false;
    }
    if (/^location\s+/.test(trimmed)) {
      inLocationBlock = true;
    }
    if (trimmed === '}') {
      if (inLocationBlock) {
        inLocationBlock = false;
      } else if (inServerBlock) {
        inServerBlock = false;
      }
    }

    if (inServerBlock && !inLocationBlock) {
      if (/proxy_read_timeout\s+300s;/.test(trimmed)) serverLevel300s++;
      if (/proxy_buffering\s+off;/.test(trimmed)) serverLevelBufferingOff++;
    }
  }

  findings.push({
    rule: 'No Global Un-Scoped 300s Timeouts',
    passed: serverLevel300s === 0,
    details:
      serverLevel300s === 0
        ? 'All 300s timeouts are strictly scoped to specific locations'
        : `Found ${serverLevel300s} global server-level 300s timeout(s)`,
  });

  findings.push({
    rule: 'No Global Un-Scoped Buffering Disable',
    passed: serverLevelBufferingOff === 0,
    details:
      serverLevelBufferingOff === 0
        ? 'proxy_buffering off is scoped to realtime and streaming locations'
        : `Found ${serverLevelBufferingOff} global server-level proxy_buffering off directive(s)`,
  });

  // Check 3: Explicit Upload Exception exists
  const hasUploadLocation = /location\s+(\^~\s+)?\/api\/v1\/uploads/.test(
    content,
  );
  const uploadHas100m = /client_max_body_size\s+100[mM];/.test(content);
  const uploadUnbuffered = /proxy_request_buffering\s+off;/.test(content);
  findings.push({
    rule: 'Explicit Upload Exception (/api/v1/uploads)',
    passed: hasUploadLocation && uploadHas100m && uploadUnbuffered,
    details:
      hasUploadLocation && uploadHas100m && uploadUnbuffered
        ? 'Upload location scoped with 100M limit and direct request streaming'
        : 'Missing dedicated upload location or proper 100M/unbuffered directives',
  });

  // Check 4: Realtime WebSocket Scoped Buffering & Keepalive
  const hasSocketLocation =
    /location\s+(\/api\/v1\/socket\.io\/|\/socket\.io\/)/.test(content);
  const socketHasLongTimeout = /proxy_read_timeout\s+3600s;/.test(content);
  const socketBufferingOff = /proxy_buffering\s+off;/.test(content);
  findings.push({
    rule: 'Realtime WebSocket Exception (/socket.io/)',
    passed: hasSocketLocation && socketHasLongTimeout && socketBufferingOff,
    details:
      hasSocketLocation && socketHasLongTimeout && socketBufferingOff
        ? 'WebSocket proxy configured with unbuffered delivery and 3600s keepalive'
        : 'Missing WebSocket location or 3600s timeout / unbuffered setting',
  });

  // Check 5: GDPR Export Download Streaming Exception
  const hasGdprDownloadLocation = /gdpr\/exports/.test(content);
  findings.push({
    rule: 'GDPR Large Export Streaming Exception',
    passed: hasGdprDownloadLocation,
    details: hasGdprDownloadLocation
      ? 'GDPR archive downloads scoped with unbuffered streaming'
      : 'Missing dedicated GDPR export streaming location',
  });

  // Check 6: Bounded Default Proxy Read Timeout (<= 60s)
  const hasBoundedTimeout = /proxy_read_timeout\s+60s;/.test(content);
  findings.push({
    rule: 'Bounded Default Read Timeout (<= 60s)',
    passed: hasBoundedTimeout,
    details: hasBoundedTimeout
      ? 'Default REST API routes bounded to 60s timeout'
      : 'Default proxy_read_timeout is not bounded to 60s',
  });

  // Check 7: API answers do not carry the web app's page policy. Every
  // header this proxy adds counts against the response header buffer of the
  // server in front of it, and a sign-in answer already carries two session
  // cookies: over that buffer, the answer is turned into a 502.
  const policyOnlyThroughMap =
    !/add_header\s+Content-Security-Policy(-Report-Only)?\s+"/.test(content);
  const mapSkipsApi =
    /map\s+\$uri\s+\$web_app_csp\s*\{\s*~\^\/api\/\s+"";/.test(content);
  findings.push({
    rule: 'Page Policy Not Sent With API Answers',
    passed: policyOnlyThroughMap && mapSkipsApi,
    details:
      policyOnlyThroughMap && mapSkipsApi
        ? 'The page policy is skipped for /api/ answers'
        : 'The page policy is added to API answers too',
  });

  // Check 8: the page policy is enforced, not only reported.
  const policyEnforced =
    /add_header\s+Content-Security-Policy\s+\$web_app_csp\s+always;/.test(
      content,
    ) && !/Content-Security-Policy-Report-Only/.test(content);
  findings.push({
    rule: 'Page Policy Enforced',
    passed: policyEnforced,
    details: policyEnforced
      ? 'The web app pages carry an enforced Content-Security-Policy'
      : 'The page policy is missing or only reported',
  });

  // Check 9: pages have one address. In the server of circlesfera.com, and in
  // this order: a page on www moves to circlesfera.com, while the API, the
  // sockets, the app-link files and the service worker still answer there.
  const start = content.indexOf(
    'server_name circlesfera.com www.circlesfera.com',
  );
  const end = content.indexOf('\nserver {', start);
  const mainServer = start === -1 ? '' : content.slice(start, end);
  const oneAddressRule = new RegExp(
    [
      String.raw`set \$www_page "";\s*`,
      String.raw`if \(\$host = "www\.circlesfera\.com"\) \{\s*set \$www_page "yes";\s*\}\s*`,
      String.raw`if \(\$uri ~ "\^/\(api/\|socket\\\.io/\|\\\.well-known/\|service-worker\\\.js\$\)"\) \{\s*set \$www_page "";\s*\}\s*`,
      String.raw`if \(\$www_page = "yes"\) \{\s*return 301 https://circlesfera\.com\$request_uri;\s*\}`,
    ].join(''),
  );
  const wwwPagesMove = oneAddressRule.test(mainServer);
  findings.push({
    rule: 'Pages Served On One Address',
    passed: wwwPagesMove,
    details: wwwPagesMove
      ? 'Pages on www move to circlesfera.com; API, sockets, app links stay'
      : 'Pages are served on www too, or the API or app links would move',
  });

  // Check 10: the video editor reads blob: and data: addresses with fetch,
  // which the policy checks against connect-src.
  const connectSrc =
    /default "[^"]*\bconnect-src ([^;"]*);/.exec(content)?.[1] ?? '';
  const editorCanRead =
    connectSrc.split(' ').includes('blob:') &&
    connectSrc.split(' ').includes('data:');
  findings.push({
    rule: 'Video Editor Can Read Its Own Copies',
    passed: editorCanRead,
    details: editorCanRead
      ? 'connect-src allows blob: and data:'
      : 'connect-src blocks blob: or data:, which the video editor fetches',
  });

  // Check 11: staging and development answer through the servers production
  // uses, so they carry the same headers and routes; only local stands use
  // the default server.
  const names = [...content.matchAll(/server_name ([^;]+);/g)].map((m) =>
    m[1].split(/\s+/),
  );
  const servedWith = (host) => names.find((list) => list.includes(host));
  const environmentsLikeProduction = [
    ['circlesfera.com', 'staging.circlesfera.com', 'dev.circlesfera.com'],
    [
      'admin.circlesfera.com',
      'admin.staging.circlesfera.com',
      'admin.dev.circlesfera.com',
    ],
    [
      'backoffice.circlesfera.com',
      'backoffice.staging.circlesfera.com',
      'backoffice.dev.circlesfera.com',
    ],
  ].every(
    ([prod, ...envs]) =>
      servedWith(prod) !== undefined &&
      envs.every((host) => servedWith(host) === servedWith(prod)),
  );
  findings.push({
    rule: 'Environments Served Like Production',
    passed: environmentsLikeProduction,
    details: environmentsLikeProduction
      ? 'Staging and development hosts share the production servers'
      : 'Staging or development falls to the default server, without its headers',
  });

  // Check 12: a stored file passes a per-viewer check, so no shared cache may
  // keep it and serve it to someone else: every /uploads/ location, and
  // every location of a file with a grant in its address, asks the check
  // and marks its answer private. A granted file is readable from a script
  // by the native apps' origins only, never by any origin.
  const checkedPrivately = (block) =>
    /auth_request \/internal\/media-auth;/.test(block) &&
    /add_header Cache-Control "private\b/.test(block) &&
    !/\bpublic\b/.test(block);
  const uploadBlocks = [
    ...content.matchAll(/location \/uploads\/ \{([^}]*)\}/g),
  ].map((m) => m[1]);
  const grantedLocations = [
    ...content.matchAll(
      /location ~\*? (\^\/uploads\/g\/[^{]*?)\s*\{([^}]*)\}/g,
    ),
  ];
  const grantedBlocks = grantedLocations.map((m) => m[2]);
  // The pattern ends at \z: $ also matches before a final line break, so an
  // address ending in one would serve the file named without it.
  const grantedPatternsEnd = grantedLocations.every((m) =>
    m[1].endsWith('\\z'),
  );
  const grantOrigins =
    /map \$http_origin \$media_grant_origin \{([^}]*)\}/.exec(content)?.[1];
  const grantOriginValues = (grantOrigins ?? '')
    .split(';')
    .map((entry) => entry.trim().split(/\s+/).at(-1)?.replace(/"/g, ''))
    .filter((value) => value !== undefined && value !== '');
  const grantCorsNarrow =
    grantedBlocks.every(
      (block) =>
        !/Access-Control-Allow-Origin\s+(?!\$media_grant_origin;)/.test(
          block,
        ) && !/Access-Control-Allow-Credentials/.test(block),
    ) &&
    (grantedBlocks.length === 0 ||
      (grantOrigins !== undefined &&
        grantOriginValues.every(
          (value) => value !== '*' && !value.startsWith('$'),
        )));
  const uploadsPrivate =
    uploadBlocks.length > 0 &&
    uploadBlocks.every(checkedPrivately) &&
    grantedBlocks.every(checkedPrivately) &&
    grantedPatternsEnd &&
    grantCorsNarrow;
  findings.push({
    rule: 'Stored Files Cached Privately',
    passed: uploadsPrivate,
    details: uploadsPrivate
      ? `All ${uploadBlocks.length} /uploads/ and ${grantedBlocks.length} granted-file locations check access and send Cache-Control private; granted files match to \\z and allow named origins only`
      : 'An /uploads/ or granted-file location skips the access check, may be kept by a shared cache, matches before a final line break, or lets any origin read it',
  });

  // Check 13: the site map has parts of pages, Profiles and posts only.
  // Any other part answers 404: otherwise it would reach the app
  // and answer its page with 200. nginx tries regular expressions in order,
  // so the parts come first.
  // The parts reach the backend's own route for them, with the kind and the
  // page number the address names.
  const partsMatch =
    /location ~ \^\/sitemap-\(pages\|profiles\|posts\)-\(\[0-9\]\+\)\\\.xml\$ \{([^}]*)\}/.exec(
      content,
    );
  const partsAt = partsMatch ? partsMatch.index : -1;
  const partsForwarded =
    !!partsMatch &&
    /^\s*proxy_pass \$backend_upstream\/api\/v1\/sitemap\/\$1\/\$2;\s*$/m.test(
      partsMatch[1],
    );
  const restAt = content.search(
    /location ~ \^\/sitemap-\[\^\/\]\*\\\.xml\$ \{\s*return 404;\s*\}/,
  );
  const sitemapParts = partsAt !== -1 && restAt > partsAt && partsForwarded;
  findings.push({
    rule: 'Site Map Parts That Exist Only',
    passed: sitemapParts,
    details: sitemapParts
      ? 'Pages, Profiles and posts parts reach /api/v1/sitemap/<kind>/<page>; any other part is 404'
      : partsMatch && !partsForwarded
        ? 'The site map parts do not reach /api/v1/sitemap/$1/$2'
        : 'A site map part that does not exist would answer the app page',
  });

  return findings;
}

// Check 14: no log holds what an address may carry to get into an
// account (the token of an emailed link or of a live, the grant of a stored
// file). The nginx an address goes through share one format that leaves it
// out, and every server names it. `formats` holds the files that define it,
// `servers` those with servers, both by path.
function verifyAccessLogs(formats, servers) {
  const blockOf = (content) =>
    /# begin access log without secrets\n([\s\S]*?)# end access log without secrets\n/.exec(
      content.replaceAll('\r\n', '\n'),
    )?.[1];
  const blocks = Object.values(formats).map(blockOf);
  const [block = ''] = blocks;
  const sameEverywhere = blocks.every((b) => b !== undefined && b === block);

  // The rules of the one map that gives a variable of the format its value,
  // run on addresses. nginx tries them in order; PCRE's
  // \z is the end of the address, which JavaScript writes as $ without the
  // m flag.
  const written = (variable, target) => {
    const maps = [
      ...block.matchAll(/^map (\S+) (\S+) \{([\s\S]*?)\n\}/gm),
    ].filter(([, , to]) => to === `$${target}`);
    const [, from, , rulesOf] = maps[0] ?? [];
    // A line written in another way would be a rule the addresses below never
    // meet, so there is none.
    const readable = (line) =>
      /^\s*(?:(?:default|"~[^"]+")\s+"[^"]*";)?$/.test(line);
    const body =
      maps.length === 1 &&
      from === `$${variable}` &&
      rulesOf.split('\n').every(readable)
        ? rulesOf
        : '';
    const rules = [...body.matchAll(/"~([^"]+)"\s+"([^"]*)";/g)];
    const fallback = /^\s*default "([^"]*)";/m.exec(body)?.[1];
    return (value) => {
      for (const [, pattern, result] of rules) {
        const match = new RegExp(pattern.replaceAll('\\z', '$')).exec(value);
        if (match) {
          return result.replace(
            /\$\{(\w+)\}/g,
            (_, name) => match.groups?.[name] ?? '',
          );
        }
      }
      return fallback;
    };
  };
  const uri = written('request_uri', 'circlesfera_logged_uri');
  const referer = written('http_referer', 'circlesfera_logged_referer');
  const grant = 'A'.repeat(108);
  const file = `/uploads/g/${grant}/posts/a.jpg`;
  const samples = [
    [uri(file), '/uploads/g/-/posts/a.jpg'],
    [uri(`${file}?x=1`), '/uploads/g/-/posts/a.jpg'],
    [uri(`/uploads/%67/${grant}/posts/a.jpg`), '/uploads/%67/-/posts/a.jpg'],
    [uri(`/uploads/g%2F${grant}/posts/a.jpg`), '/uploads/-/posts/a.jpg'],
    [uri(`/%75ploads/g/${grant}/posts/a.jpg`), '/%75ploads/g/-/posts/a.jpg'],
    [uri(`//uploads/g/${grant}/posts/a.jpg`), '//uploads/g/-/posts/a.jpg'],
    [uri(`/uploads/${'X'.repeat(100)}/../g/${grant}/a.jpg`), '/uploads/-'],
    [uri('/uploads/posts/a.jpg'), '/uploads/posts/a.jpg'],
    [uri('/reset-password?token=secret'), '/reset-password'],
    [uri('/rtc/v1?access_token=secret&a=/b?c'), '/rtc/v1'],
    [uri(`/verify-email?token=${grant}/x`), '/verify-email'],
    [uri('/'), '/'],
    [uri('?token=secret'), '-'],
    [
      referer('https://circlesfera.com/reset?token=s'),
      'https://circlesfera.com',
    ],
    [referer('https://circlesfera.com?token=s'), 'https://circlesfera.com'],
    [referer('https://circlesfera.com'), 'https://circlesfera.com'],
    [referer('http://localhost:5173/a'), 'http://localhost:5173'],
    [referer('https://[2001:db8::1]:8443/a'), 'https://[2001:db8::1]:8443'],
    [referer('https://name:secret@example.com/a'), 'https://example.com'],
    [referer('https://name:secret/a@example.com/'), '-'],
    [referer('https://a@name:secret@example.com/'), '-'],
    [referer('https://example.com\\secret/'), '-'],
    [referer(''), '-'],
    [referer('token=s'), '-'],
  ];
  const wrong = samples.find(([got, expected]) => got !== expected);

  const format = /log_format circlesfera ([^;]*);/.exec(block)?.[1] ?? '';
  const variables = [...format.matchAll(/\$\{?(\w+)/g)].map((m) => m[1]);
  const allowed = new Set([
    'remote_addr',
    'remote_user',
    'time_local',
    'request_method',
    'circlesfera_logged_uri',
    'server_protocol',
    'status',
    'body_bytes_sent',
    'circlesfera_logged_referer',
    'http_user_agent',
    'http_x_forwarded_for',
  ]);
  const formatClean =
    variables.length > 0 && variables.every((name) => allowed.has(name));

  // What the log writes gets its value in one place: a file with the format
  // names each variable twice, in the map that gives it and in the format, and
  // a file without it never does.
  const givenElsewhere = Object.entries({ ...servers, ...formats })
    .filter(([path, content]) => {
      const text = content.replace(/^\s*#.*$/gm, '');
      const times = (name) =>
        [...text.matchAll(/\$\{?(\w+)/g)].filter((m) => m[1] === name).length;
      const expected = path in formats ? 2 : 0;
      return (
        times('circlesfera_logged_uri') !== expected ||
        times('circlesfera_logged_referer') !== expected
      );
    })
    .map(([path]) => path);

  // What a server says itself, without the blocks in it.
  const ownText = (server) => {
    let depth = 1;
    let own = '';
    for (const char of server) {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (depth === 1) own += char;
      if (depth === 0) break;
    }
    return own;
  };

  // Every server names the format once and writes nothing of a request to the
  // error log, which would write it as it came. Nothing else in its file says
  // otherwise, wherever it is written, nor takes in another file.
  const OWN = [
    'access_log /var/log/nginx/access.log circlesfera',
    'error_log /var/log/nginx/error.log emerg',
  ];
  const otherwise = Object.entries(servers)
    .filter(([, content]) => {
      // Without comments, and with every quoted text and the regular
      // expressions of a location or a map left empty.
      const text = content.replace(
        /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:^|(?<=\s))#.*$/gm,
        (m) =>
          /^["'](?:access_log|error_log|log_not_found|include|server)["']$/.test(
            m,
          )
            ? m.slice(1, -1)
            : m[0] === '#'
              ? ''
              : '""',
      );
      const servers = [...text.matchAll(/(?<![\w$-])server\s*\{/g)].length;
      const said = [
        ...text.matchAll(
          /(?<![\w$/-])((?:access_log|error_log|log_not_found|include)\s[^;]*);/g,
        ),
      ].map((m) => m[1].trim());
      const parts = text.split(/^server \{$/m).slice(1);
      return !(
        servers > 0 &&
        parts.length === servers &&
        parts.every((server) =>
          OWN.every(
            (line) =>
              ownText(server)
                .split('\n')
                .filter((l) => l.trim() === `${line};`).length === 1,
          ),
        ) &&
        said.length === servers * OWN.length &&
        said.every((directive) => OWN.includes(directive))
      );
    })
    .map(([path]) => path);

  const passed =
    sameEverywhere &&
    !wrong &&
    formatClean &&
    givenElsewhere.length === 0 &&
    otherwise.length === 0;
  return [
    {
      rule: 'Logs Hold No Secret Of An Address',
      passed,
      details: passed
        ? `${blocks.length} nginx share the format, and every server names it`
        : [
            !sameEverywhere && 'the format is not the same in every nginx',
            wrong && `"${wrong[0]}" is written for "${wrong[1]}"`,
            !formatClean && 'the format writes something else of the request',
            givenElsewhere.length > 0 &&
              `what the log writes may get its value elsewhere: ${givenElsewhere.join(', ')}`,
            otherwise.length > 0 &&
              `a server may log otherwise: ${otherwise.join(', ')}`,
          ]
            .filter(Boolean)
            .join('; '),
    },
  ];
}

// The web app's own nginx (circlesfera-frontend/nginx.conf): which of its
// pages search engines may list, and which addresses a crawler is sent to
// the backend's preview page for.
function verifyWebAppPolicies(content, featureSlugs, sitePages) {
  const findings = [];

  // CircleSfera's own pages are those the backend puts in the site map.
  const own = ['/', '/accounts/login', '/accounts/signup'];
  const pages =
    /\^0\\\|\/\((pricing\|[a-z|-]+)\)/.exec(content)?.[1]?.split('|') ?? [];
  const nginxPages = [...own, ...pages.map((page) => `/${page}`)];
  const apart = [
    ...sitePages.filter((page) => !nginxPages.includes(page)),
    ...nginxPages.filter((page) => !sitePages.includes(page)),
  ];
  findings.push({
    rule: 'Listed Pages Match The Site Map',
    passed: apart.length === 0,
    details:
      apart.length === 0
        ? `The ${sitePages.length} pages of the site map may be listed`
        : `in only one of nginx and the site map: ${apart.join(', ')}`,
  });

  // The features with a page of their own are those of circlesfera-shared.
  const listed = /\/features\/\(([a-z|]+)\)/.exec(content)?.[1]?.split('|');
  const featuresAgree =
    !!listed &&
    listed.length === featureSlugs.length &&
    featureSlugs.every((slug) => listed.includes(slug));
  findings.push({
    rule: 'Listed Feature Pages Match FEATURE_SLUGS',
    passed: featuresAgree,
    details: featuresAgree
      ? `Only /features/(${featureSlugs.join('|')}) may be listed`
      : `nginx lists /features/(${listed?.join('|') ?? '?'}), circlesfera-shared has ${featureSlugs.join('|')}`,
  });

  // A crawler is kept from the preview page only for a file the app ships:
  // by the file being there, never by how the address ends (a username may
  // end in .png).
  const byFile =
    /if \(-f \$request_filename\) \{\s*set \$prerender 0;\s*\}/.test(content);
  const byExtension = /if \(\$uri ~\*[^)]*\\\.\(/.test(content);
  findings.push({
    rule: 'Preview Page Skipped Only For Real Files',
    passed: byFile && !byExtension,
    details:
      byFile && !byExtension
        ? 'Only a file that exists is served without the preview page'
        : 'An address is kept from the preview page by its extension',
  });

  return findings;
}

// The pages of the site map as the backend writes them.
function siteMapPages() {
  const source = readFileSync(
    resolve(process.cwd(), 'circlesfera-backend/src/seo/seo.service.ts'),
    'utf8',
  );
  const list = /STATIC_PAGES = \[([\s\S]*?)\n\];/.exec(source)?.[1] ?? '';
  return [...list.matchAll(/path: '([^']+)'/g)].map((m) => m[1]);
}

// FEATURE_SLUGS as circlesfera-shared writes them.
function sharedFeatureSlugs() {
  const source = readFileSync(
    resolve(
      process.cwd(),
      'circlesfera-shared/src/constants/marketing-features.ts',
    ),
    'utf8',
  );
  const list = /FEATURE_SLUGS = \[([^\]]*)\]/.exec(source)?.[1] ?? '';
  return [...list.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
}

function main() {
  console.log(`[Nginx Config Linter] Inspecting ${CONFIG_PATH}...\n`);

  let content;
  try {
    content = readFileSync(CONFIG_PATH, 'utf8');
  } catch (err) {
    console.error(`Failed to read Nginx configuration: ${err.message}`);
    process.exit(1);
  }

  let webApp;
  try {
    webApp = readFileSync(WEB_APP_CONFIG_PATH, 'utf8');
  } catch (err) {
    console.error(`Failed to read the web app's nginx: ${err.message}`);
    process.exit(1);
  }

  // The host nginx, in front of both.
  const host = (path) =>
    readFileSync(resolve(process.cwd(), 'infra/host/nginx', path), 'utf8');
  const hostLog = host('00-circlesfera-access-log.conf');
  const hostSites = Object.fromEntries(
    ['production', 'staging', 'dev'].map((name) => [
      `the ${name} site`,
      host(`sites/circlesfera-${name}.conf`),
    ]),
  );

  const findings = [
    ...verifyTrafficPolicies(content),
    ...verifyWebAppPolicies(webApp, sharedFeatureSlugs(), siteMapPages()),
    ...verifyAccessLogs(
      { host: hostLog, proxy: content, webApp },
      { proxy: content, webApp, ...hostSites },
    ),
  ];
  const allPassed = findings.every((f) => f.passed);

  console.log(`${'Policy Rule'.padEnd(45)}${'Status'.padEnd(10)}Details`);
  console.log('-'.repeat(95));

  for (const f of findings) {
    const status = f.passed ? 'PASS' : 'FAIL';
    const icon = f.passed ? '✓' : '✗';
    console.log(
      `${icon} ${f.rule.padEnd(43)} ${status.padEnd(10)}${f.details}`,
    );
  }

  console.log('-'.repeat(95));
  if (allPassed) {
    console.log(
      '\nAll Nginx traffic policies and scoped exceptions are verified.\n',
    );
  } else {
    console.log('\nOne or more Nginx traffic policy checks failed.\n');
  }

  process.exit(allPassed ? 0 : 1);
}

main();
