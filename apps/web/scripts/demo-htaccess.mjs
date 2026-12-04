// Hébergement statique (Hostinger / Apache) : toutes les pages renvoient vers index.html
import { writeFileSync } from 'node:fs';
writeFileSync(
  new URL('../dist-demo/.htaccess', import.meta.url),
  `Options -Indexes
RewriteEngine On
RewriteBase /
RewriteCond %{REQUEST_FILENAME} -f [OR]
RewriteCond %{REQUEST_FILENAME} -d
RewriteRule ^ - [L]
RewriteRule ^ index.html [L]
<IfModule mod_headers.c>
  Header set X-Content-Type-Options "nosniff"
  Header set Referrer-Policy "no-referrer"
  Header set X-Frame-Options "SAMEORIGIN"
</IfModule>
`,
);
console.log('dist-demo/.htaccess écrit');
