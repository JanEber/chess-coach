# Chess Coach

An installable web app: play a human-like bot (Maia), get feedback on each move (Stockfish), and see which mistakes repeat in your chess.com games. Written explanations come from Groq or Google Gemini with your own API key, entered in the app. No key and no game data are part of this repository.

## Run

It is plain static files. Serve the folder over HTTP, for example `python3 -m http.server`, or publish it with GitHub Pages (Settings, Pages, deploy from branch `main`, folder `/`).

## Licences

This project is released under the GNU GPL v3 (see `LICENSE`). It includes:

- [Stockfish](https://github.com/official-stockfish/Stockfish), compiled by [stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL-3.0). `engine/`
- [Maia](https://github.com/CSSLab/maia-chess) network weights (GPL-3.0), base64 encoded. `maia/`
- [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause). `js/chess.js`
- cburnett chess pieces by Colin M.L. Burnett, as shipped in [chessground](https://github.com/lichess-org/chessground) (GPL). `css/pieces.css`
