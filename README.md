# Answer Back

A [Schwung](https://github.com/charlesvestal/schwung) tool for Ableton Move. Play a phrase on the pads and stop. Move answers on the same track, in your own style. Then it is your turn again.

It learns only from you, while you play: which pads, what rhythm, how hard and how long. So it starts out knowing nothing and gets more to say as you go on.

> **Not yet tried on a real Move.** It is tested against a simulated one. Back up sets you care about first.

## Hear it

You are mostly on the left, Move mostly on the right. Made with the real module, a simulated player and a plain test sound, not Move's.

- [Melody over a beat](demo/1-melody.mp3)
- [Drums](demo/2-drums.mp3)
- [Chords, with Move stopped](demo/3-free.mp3)

## Install

In Schwung Manager (`http://move.local:7700`), choose **Install Custom Module → From GitHub URL** and paste this repository's address. Then open Answer Back from Schwung's Tools menu.

Needs Schwung 1.11.0 or newer.

## Controls

| Do this | What happens |
| --- | --- |
| Play, then stop | Move answers |
| Play during an answer | It stops and listens |
| Turn the wheel | Answers closer to what you just played, or freer |
| Click the wheel | Another answer to the same phrase |
| Hold Shift | Shows Move's own screen |
| Back | Leaves |

Everything else on Move works as usual: tracks, Play, Record, knobs, steps.

## Good to know

- **It uses only pads you have played.** So it stays in your scale and your kit, and you decide which notes it may use. It works for melodies, chords and drums.
- **With Move running**, an answer starts a whole number of half bars after your phrase did (whole bars in 3/4 and the like), and keeps your timing, swing included. You can rest inside a phrase: until the answer starts, whatever you play still belongs to it.
- **With Move stopped**, it answers about half a second after you let go.
- **It listens only when the pads are notes.** If the screen says "Press a track", press a track button.
- **Any button ends an answer.** The answer is played by pressing Move's pads, and in Session view those would launch clips.
- **Each track is learned by itself**, up to 1,024 steps. It forgets everything when you leave or open Set Overview.
- **Changing the scale, octave or kit** moves the notes under the pads, and the answers with them.
- **Leave with Back.** Shift + volume + Back puts a tool aside without telling it, and then Schwung's shortcuts on the track buttons stay off until you have opened and left Answer Back again.
- **To record**, press Record on Move. Your phrases and the answers should both end up in the clip.

## Build it yourself

You need Node, Python and Schwung's sources.

```sh
pip install ziglang==0.13.0
git clone --depth 1 --branch v1.11.0 https://github.com/charlesvestal/schwung ../schwung
./build.sh ../schwung/src/
```

`build.sh` runs the real module against a simulated Move and a simulated player, then packs `answer-back-module.tar.gz`.

To release, set `version` in `answer-back/module.json` and push a tag with the same number, such as `v0.1.0`. GitHub builds, tests, attaches the package and updates `release.json`.

## How it works

- `src/answer.h`: the memory, and how an answer is made. It finds the places where you played what was just answered, up to four steps back, and goes on the way you did there. Many answers are drafted while you are quiet, and the best is played: as long as your phrase, in the groove, ending the way you end, and not the same thing over again.
- `src/answer_back.c`: hears the pads, decides when your turn is over, and presses Move's pads.
- `answer-back/ui.js`: the screen and the wheel.
- `tests/`: a model of Move in C, and the tests.

## Credits

The idea is from François Pachet's [Continuator](https://www.francoispachet.fr/?p=4360) (2003). How a tool can share the pads with Move is from [SHMOVE](https://github.com/ClownBaby420/schwung-shmove) by clownbaby, MIT (see `answer-back/LICENSE-shmove`). The headers in `src/host/` are from Schwung, © Charles Vestal, MIT (see `answer-back/LICENSE-schwung`).

MIT license.
