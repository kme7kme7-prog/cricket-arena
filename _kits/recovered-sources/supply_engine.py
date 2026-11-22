"""Supply rule ("断粮", supply-1) for the pinned generals-bots engine.

Reusable engine layer for the cricket-arena first game. Wraps the THIRD-PARTY
`generals.core.game.step` (strakam/generals-bots @ 954927f508aa47899019d66317cc313af3e9cc19)
WITHOUT modifying any third-party source.

Rule (PROJECT_BRIEF.md, first version — the only added rule):
  Before each production settlement, flood-fill from the player's general over
  4-neighbour (up/down/left/right) tiles OWNED BY THAT PLAYER. A tile receives
  its normal production increment only if it lies in that connected region.
  Disconnected tiles keep ownership and armies and may still move. Reconnected
  tiles resume at the next scheduled settlement; missed production is voided
  (never paid retroactively). Movement, combat, fog and the standard production
  rhythm (structures +1 every 2 ticks on even ticks, all owned land +1 every
  50 ticks; no income on the tick the game is decided) are unchanged.

Implementation: run the standard `game.step`, then subtract exactly the
standard income that landed on tiles not connected to their owner's general.
The standard income is known analytically (game.global_update), so the result
is identical to gating production before settlement. `supply=False` returns
the untouched standard result (standard games are preserved bit-for-bit).

Public API (for demo scripts, future real-bot runners and the replay viewer):
  SUPPLY_RULE                  metadata dict, freeze into match records
  supplied_mask(state, p)      (H,W) bool: player p's tiles connected to general
  supply_masks(state)          (N,H,W) bool, one plane per player
  step(state, actions, *, supply=True, general_trade=False)
                               drop-in replacement for game.step (ENG-003/004
                               integration contract: mirrors game.step);
                               `supply_step` is a backward-compatible alias
  get_supply_observation(state, p)
                               fog-safe dict: base Observation + OWN supply
                               mask only. Enemy supply is NOT exposed: a visible
                               enemy tile's connectivity depends on remote fog
                               terrain, so any full-map-derived enemy mask would
                               leak fogged info. Spectators use the full-map
                               `supplied` field in the demo records instead.

All functions are JAX-pure and jit/vmap-compatible (flood fill is a bounded
fixed-point iteration, H*W rounds).
"""
import os

os.environ.setdefault("JAX_PLATFORMS", "cpu")

from functools import partial

import jax
import jax.numpy as jnp

from generals.core import game
from generals.core.game import GameState, GameInfo

__all__ = [
    "SUPPLY_RULE", "supplied_mask", "supply_masks", "step", "supply_step",
    "get_supply_observation",
]

SUPPLY_RULE = {
    "id": "supply-1",
    "base": "strakam/generals-bots@954927f508aa47899019d66317cc313af3e9cc19 standard 1v1",
    "connectivity": "4-neighbour, same-owner tiles, from the player's live general",
    "effect": "production increments only on connected tiles; missed production voided",
    "unchanged": ["movement", "combat", "fog", "production rhythm", "no income on deciding tick"],
}


def _flood(owned: jnp.ndarray, seed: jnp.ndarray) -> jnp.ndarray:
    """Reachability from `seed` through `owned` tiles, 4-neighbour only.

    Bounded fixed-point dilation: H*W rounds always suffice (a shortest path
    visits at most H*W cells). Diagonals never connect; neutral or enemy tiles
    never bridge.
    """
    H, W = owned.shape

    def body(_, reach):
        # nb[r,c] = reach of the four neighbours: pad so row r sees reach[r+1]
        # (from below) / reach[r-1] (from above), col c sees reach[c+1] / reach[c-1].
        from_below = jnp.pad(reach[1:, :], ((0, 1), (0, 0)))
        from_above = jnp.pad(reach[:-1, :], ((1, 0), (0, 0)))
        from_right = jnp.pad(reach[:, 1:], ((0, 0), (0, 1)))
        from_left = jnp.pad(reach[:, :-1], ((0, 0), (1, 0)))
        return owned & (reach | from_below | from_above | from_right | from_left)

    return jax.lax.fori_loop(0, H * W, body, seed & owned)


@jax.jit
def supply_masks(state: GameState) -> jnp.ndarray:
    """(N,H,W) bool: for each player, owned tiles connected to their general.

    A captured/eliminated player has no live general, so their plane is empty.
    Neutral tiles are never supplied.
    """
    seeds = state.generals[None] & state.ownership  # live general tiles per player
    return jax.vmap(_flood)(state.ownership, seeds)


@jax.jit
def supplied_mask(state: GameState, player_idx: int) -> jnp.ndarray:
    """(H,W) bool: player `player_idx`'s tiles connected to their general."""
    seed = state.generals & state.ownership[player_idx]
    return _flood(state.ownership[player_idx], seed)


@partial(jax.jit, static_argnames=("supply", "general_trade"))
def step(state: GameState, actions: jnp.ndarray, *,
         supply: bool = True, general_trade: bool = False
         ) -> tuple[GameState, GameInfo]:
    """Drop-in replacement for game.step with the supply rule.

    Canonical name `step` mirrors generals.core.game.step (ENG-003/ENG-004
    integration contract). `supply_step` is a backward-compatible alias.

    supply=False -> exactly the standard game.step result (bit-for-bit).
    supply=True  -> standard moves/combat/end conditions, but production is
                    paid only on tiles connected to their owner's general.
    """
    new_state, _ = game.step(state, actions, general_trade=general_trade)
    if not supply:
        return new_state, game.get_info(new_state)

    # Standard income actually paid by game.step this tick (game.global_update):
    active = new_state.winner < 0  # no income on the deciding tick (and after)
    owned = jnp.any(new_state.ownership, axis=0)
    t = new_state.time
    inc_all = jnp.where(active & (t % 50 == 0), owned, False)
    structures = (new_state.generals | new_state.castles) & owned
    inc_struct = jnp.where(active & (t % 2 == 0), structures, False)
    standard_income = inc_all.astype(jnp.int32) + inc_struct.astype(jnp.int32)

    # Void the part of that income which landed on disconnected tiles.
    supplied_owned = jnp.any(supply_masks(new_state) & new_state.ownership, axis=0)
    armies = new_state.armies - standard_income * (~supplied_owned).astype(jnp.int32)
    new_state = new_state._replace(armies=armies)
    return new_state, game.get_info(new_state)


# Backward-compatible alias (demo/verify scripts and earlier callers use this name).
supply_step = step


def get_supply_observation(state: GameState, player_idx: int) -> dict:
    """Fog-safe supply observation for a player script — OWN side only.

    Returns the standard fog-safe Observation plus:
      supplied_own_cells  (H,W) bool — own tiles connected to own general
                                       (own tiles are always visible to self)

    Enemy supply status is deliberately NOT exposed. Whether a visible enemy
    tile is connected to the enemy general depends on terrain and ownership in
    the remote fog, so any enemy supply mask derived from the full map — even
    clipped to the viewer's 3x3 visibility — would leak fogged information
    (e.g. "that visible enemy tile is cut" implies a cut somewhere in the fog).
    Players reason about enemy supply only from what they can actually see.
    Spectator replay instead uses the full-map `supplied` field carried in the
    teaching/demo records (artifacts/supply-demo*.json).
    """
    obs = game.get_observation(state, player_idx)
    return {
        "observation": obs,
        "supplied_own_cells": supplied_mask(state, player_idx),
    }