import re
import unittest
from io import BytesIO

from openpyxl import Workbook

from app.tool_processors import (
    generate_seat_labels_pdf_v2, prepare_seat_roster, seat_label_pages,
)


def roster_bytes(counts, long_id=False):
    book = Workbook()
    sheet = book.active
    sheet.append(["考场号", "座位号", "姓名", "学号"])
    for room, count in enumerate(counts, 1):
        for seat in reversed(range(1, count + 1)):
            identifier = "8" * 100 if long_id and seat == 1 else "202600123456789"
            sheet.append([room, seat, "张三", identifier])
    data = BytesIO()
    book.save(data)
    return data.getvalue()


def pages(pdf):
    return len(re.findall(rb"/Type\s*/Page\b", pdf.getvalue()))


class SeatLabelsTest(unittest.TestCase):
    def test_cut_order(self):
        for capacity in (20, 30):
            for n in (1, 19, 20, 30, 31, 128, 320, 930):
                keys = [(i // 40 + 1, i % 40 + 1) for i in range(n)]
                sheets = list(seat_label_pages(keys, capacity, "stack_cut"))
                self.assertEqual(len(sheets), (n + capacity - 1) // capacity)
                collected = [sheet[i] for i in range(capacity) for sheet in sheets if i < len(sheet)]
                self.assertEqual(collected, keys)
                if capacity == 30 and n == 320:
                    self.assertEqual((sheets[0][0], sheets[-1][0], sheets[0][1]),
                                     ((1, 1), (1, 11), (1, 12)))

    def test_numbers(self):
        for mode, expected in (("stack_cut", 12), ("room_page", 16)):
            pdf = generate_seat_labels_pdf_v2(mode, "numbers", num_rooms=8, num_seats=40)
            self.assertEqual(pages(pdf), expected)

    def test_roster(self):
        check = prepare_seat_roster(roster_bytes([40, 36, 40, 12]), "学号", 40)
        self.assertTrue(check["ok"])
        self.assertEqual([w["room_no"] for w in check["warnings"]], [2])
        for mode, expected in (("stack_cut", 8), ("room_page", 7)):
            pdf = generate_seat_labels_pdf_v2(mode, "roster", "none", roster_precheck=check, id_column="学号")
            self.assertEqual(pages(pdf), expected)

    def test_consecutive_short_rooms(self):
        check = prepare_seat_roster(roster_bytes([39, 37, 5]), "学号", 40)
        self.assertEqual([w["room_no"] for w in check["warnings"]], [1, 2])
        check = prepare_seat_roster(roster_bytes([40, 1]), "学号", 40)
        self.assertFalse(check["warnings"])
        self.assertFalse(prepare_seat_roster(roster_bytes([40]), "学号", 30)["ok"])

    def test_small_type_preview(self):
        check = prepare_seat_roster(roster_bytes([40], True), "学号", 40)
        self.assertEqual([w["type"] for w in check["warnings"]], ["字号过小"])
        pdf = generate_seat_labels_pdf_v2("stack_cut", "roster", roster_precheck=check,
                                          id_column="学号", exceptions_only=True)
        self.assertEqual(pages(pdf), 1)

    def test_stack_guide_and_numbers(self):
        from unittest.mock import patch
        from reportlab.pdfgen.canvas import Canvas

        with patch.object(Canvas, "drawRightString") as marker:
            pdf = generate_seat_labels_pdf_v2("stack_cut", "numbers", num_rooms=8,
                                              num_seats=40, stack_numbers=True, stack_guide=True)
            self.assertEqual(pages(pdf), 12)
            marks = [call.args[-1] for call in marker.call_args_list]
            self.assertEqual(marks.count("01/30"), 11)
            self.assertEqual(marks.count("30/30"), 1)
            self.assertEqual(len(marks), 320)
            marker.reset_mock()
            pdf = generate_seat_labels_pdf_v2("room_page", "numbers", num_rooms=1,
                                              num_seats=31, stack_numbers=True, stack_guide=True)
            self.assertEqual(pages(pdf), 2)
            marker.assert_not_called()

    def test_default_guide_without_numbers(self):
        from unittest.mock import patch
        from reportlab.pdfgen.canvas import Canvas

        check = prepare_seat_roster(roster_bytes([21]), "学号", 40)
        with patch.object(Canvas, "drawRightString") as marker, patch.object(Canvas, "drawCentredString") as text:
            pdf = generate_seat_labels_pdf_v2("stack_cut", "roster", "none", roster_precheck=check,
                                              id_column="学号")
            self.assertEqual(pages(pdf), 3)
            marker.assert_not_called()
            labels = [call.args[-1] for call in text.call_args_list]
            self.assertIn("第 11 叠 / 共 11 叠", labels)
            self.assertIn("1-21 至 1-21", labels)
            self.assertIn("共 1 张桌贴", labels)
