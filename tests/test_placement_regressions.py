import unittest

import numpy as np

import configure_modes
from cocbot import (
    placement_batch_limit,
    placement_points,
    requires_single_verify,
    wall_drop_confirmed,
)


class FakeGrid:
    def to_screen(self, x, y):
        return np.array([2 * x + 3 * y, 3 * x + 4 * y], dtype=float)


class PlacementRegressionTests(unittest.TestCase):
    def test_even_footprint_drop_accounts_for_game_anchor(self):
        grid = FakeGrid()
        tile, drag = placement_points(grid, 20, 20, 4, (5, 7))
        self.assertTrue(np.allclose(drag - tile, (7.5, 10.5)))
        _, odd_drag = placement_points(grid, 20, 20, 3, (5, 7))
        self.assertTrue(np.allclose(odd_drag - grid.to_screen(20, 20), (5, 7)))

    def test_large_and_bottom_buildings_are_single_verified(self):
        self.assertTrue(requires_single_verify("army", 4, 600, 610))
        self.assertTrue(requires_single_verify("army", 3, 690, 705))
        self.assertFalse(requires_single_verify("wall", 1, 900, 910))

    def test_walls_are_never_batch_replayed_and_map_change_confirms_drop(self):
        self.assertEqual(placement_batch_limit(True, {"wall_drag_batch": 16}), 1)
        self.assertGreater(placement_batch_limit(False, {"stack_drag_batch": 4}), 1)
        self.assertTrue(wall_drop_confirmed(5.0, 7.0))
        self.assertFalse(wall_drop_confirmed(3.0, 7.0))

    def test_configure_plan_covers_all_multi_state_and_directional_buildings(self):
        items = []
        for def_id in sorted(configure_modes.CONFIGURABLE_IDS):
            item = {"defId": def_id, "x": 1, "y": 2, "cx": 1.5, "cy": 2.5, "size": 1}
            if def_id in configure_modes.DIRECTIONAL_IDS:
                item["facing"] = 359
            else:
                item["mode"] = next(iter(configure_modes.MODE_ALIASES[def_id]))
            items.append(item)
        plan = configure_modes.build_configure_plan({"items": items})
        self.assertEqual({entry["defId"] for entry in plan}, configure_modes.CONFIGURABLE_IDS)
        directions = {entry["defId"]: entry["angle"] for entry in plan if entry["kind"] == "direction"}
        self.assertEqual(directions["air-sweeper"], 0)
        self.assertEqual(directions["firespitter"], 0)

    def test_town_hall_popup_uses_label_bounds_not_assumed_card_order(self):
        rows = [
            {"text": "Archer Hall", "bbox": [0.1, 0.2, 0.2, 0.1]},
            {"text": "Wizard Hall", "bbox": [0.6, 0.3, 0.2, 0.1]},
        ]
        row, label = configure_modes._town_hall_choice_rows(rows, "wizard")
        self.assertEqual(label, "wizard hall")
        self.assertEqual(configure_modes._ocr_row_center(row, (100, 50), (1000, 400)), (800, 190))
        self.assertIsNone(configure_modes._ocr_row_center({"text": "Wizard Hall"}, (0, 0), (1, 1)))

    def test_bad_direction_values_are_ignored_and_rotation_is_fallback(self):
        item = {
            "defId": "firespitter", "x": 1, "y": 2, "cx": 2.5, "cy": 3.5,
            "size": 3, "facing": float("nan"), "rotation": 180,
        }
        plan = configure_modes.build_configure_plan({"items": [item]})
        self.assertEqual(plan[0]["angle"], 180)


if __name__ == "__main__":
    unittest.main()
