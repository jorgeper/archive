# The Count

A short first-person horror game for the browser. Something in an empty boarding school is playing hide and seek with you. While it counts, you are safe.

The first round can be played: find what the classroom holds while it counts, hide, listen to it go by, and reach the pillar in the courtyard. What the whole game should be is in [BRIEF.md](BRIEF.md).

Use headphones, in a dark room.

## Play it here

```sh
npm start          # then open http://localhost:5610
```

There is nothing to build. The game is plain files, and any web server can serve them. Chrome or Edge on a computer with a mouse and a graphics card.

`WASD` walk, `Shift` run (it is heard), `E` use, `H` a hint, `Esc` pause. Spanish and English, both the text and the voice.

## The voice

The voice is synthetic, in both languages: `assets/voice/`. How it was made is in [CREDITS.md](CREDITS.md).

## Developer mode

`Ctrl+D`, on this machine or with `?dev` in the address. It is there so that somebody who finds the game too frightening can still test all of it: no scares, bright rooms, cannot be caught, walk fast, jumps to every moment of the round, and a line that says what to do next and what the thing is doing.

## Check it

```sh
npm install        # once
npm run check      # about half a minute
npm run check -- play       # only one of tools/checks
node tools/pictures.mjs shots room inside       # pictures of set places, to look at
```

The checks open the real game in Chrome, each on a port of its own. One plays the round to the end, one is caught, one presses Play as a person does (the mouse, the whole screen, Esc and back), and one measures by ear where the count comes from.

## Where things are

| | |
|---|---|
| `src/game.js` | the round: beginning, hiding, being caught, winning |
| `src/seeker.js` | what it does, in order, as one script |
| `src/world.js`, `src/figure.js`, `src/post.js` | the school and its light, the figure, the picture |
| `src/audio.js`, `src/voices.js` | sound that has a place, behind walls and doors |
| `src/puzzle.js`, `src/text.js`, `src/hints.js` | who sits where, all the words, the hints |
| `src/dev.js` | developer mode |
| `tools/school.py` | builds the school in Blender and bakes its light: `assets/school.glb`, `src/plan.json` |
| `tools/voices.py` | made the voice. The takes it starts from are not included |

What is used from others, and its licences: [CREDITS.md](CREDITS.md).
