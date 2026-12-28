# The Count: the brief

## What it is

A short first-person horror game for the browser, about 15 minutes, for headphones and a dark room. It comes after an earlier game and keeps what worked there: the length, the puzzles, the ambience, the small noises in the background, a few real scares, and an enemy that is only ever hinted at.

## The story

- **You** are checking that an old boarding school is empty, the night before it is demolished. Little by little you realise that you were a pupil there.
- **It** was never a child. It lived in the building, heard children playing, and learned the only game it knows. It keeps to the rules, mostly.
- **The secret:** you played with it once. The next turn to count was yours, and you went home.

Nothing explains this outright. The player pieces it together.

## How a round works

1. It counts down, out loud, somewhere in the building. While it counts it does not move, so that is the time to search and to solve. Where the voice comes from says where it is.
2. The player hides before the count ends.
3. It looks for the player.
4. The player reaches the pillar in the courtyard and touches it. That wins the round.

The rule behind it all: the counting is the safe part. Silence is the frightening one.

## The five rounds

1. **A long count, far away.** It teaches the rules. It never enters the room the player hides in.
2. **The dormitory.** The player passes a bed with something too long under its sheet. On the way back the bed is empty.
3. **The wardrobe.** It stops counting early.
4. **The light at the pillar goes out.** The counting is now in the same room as the player.
5. **Your turn.** The player covers their eyes and counts to twenty, and hears it run off to hide. The front door is open. They leave and drive home, and from the back seat comes a small giggle.

## The look

Moonlight. Realistic, dark and quiet. Walls faded green below and dirty cream above, patterned floor tiles, tall shuttered windows, slats of blue moonlight, dark wood. The bulb at the pillar is the only warm light in the game.

## The figure

Far too tall, and it stands and moves like a child playing. It is never shown clearly or in full: a shape at the end of a corridor, fingers on a rail, a sleeve through the slats. No face. Leave it to the imagination.

## Learned from the earlier game

- Real fear matters more than features.
- Jump scares are few, happen once each, and none come in the opening minutes or while the player hides: there they have to trust their ears.
- Anything the story opens is seen to open. An instant jump reads as a bug.
- No objects to push or use that serve nothing. They felt random.
- Hints for a player who is stuck.
- A developer mode, on localhost or with `?dev` only: no scares, bright rooms, cannot be caught, jump to any point, and a line saying what to do next. The game has to be testable by someone who finds it too scary to play.
- Test the real start too, with pointer lock and full screen on. Tests that switched them off missed a bug there.

## Decided with the first round

- Text and voice are in Spanish and English, both.
- The first puzzle: the blackboard has twelve names, eleven struck out. The one left is whose turn it is to count; the seating plan on the teacher's table says which desk is theirs, and the key to the courtyard is in it.
- The voice is "A child", chosen by ear from five.
- It counts backwards, from fifty to one, so that the player hears how little is left. Once the player hides it loses patience and skips by tens: forty, thirty, twenty, ten, three, two, one.
- It is built with three.js, as plain files with nothing to build, and with sounds, textures and the figure's mesh taken from the earlier game.

## Still open

- What the puzzles of rounds 2 to 5 are.
- The era, the name of the school, and who sent the player.
- The ending in the car: liked in outline, not worked out.
