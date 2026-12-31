# Third-party notices

The bundled runtime in `server.bundle.cjs`, `web-ui/` and `admin-ui/` includes:

## ssh2

Copyright Brian White. All rights reserved.

The ssh2 runtime additionally bundles its pure-JavaScript dependencies `asn1`, `bcrypt-pbkdf`, `safer-buffer` and `tweetnacl` under their respective MIT/Unlicense-compatible licenses. The optional native `cpu-features` and `sshcrypto.node` accelerators are intentionally not included; ssh2 falls back to its pure-JavaScript implementation.

## xterm.js and @xterm/addon-fit

Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)

The xterm.js and FitAddon styles and JavaScript are bundled locally under `web-ui/`; no CDN or remote font is loaded.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
