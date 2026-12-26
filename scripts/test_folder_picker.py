"""Exercise host integration without opening dialogs or touching user photos."""
import sys
import unittest
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "culling"))
import server


def result(path="", code=0):
    return CompletedProcess([], code, path, "")


@patch.object(server.sys, "platform", "linux")
@patch.dict(server.os.environ, {"WSL_DISTRO_NAME": "Ubuntu"})
class PickerTest(unittest.TestCase):
    @patch.object(server.subprocess, "run")
    def test_windows_path(self, run):
        windows = r"C:\Users\Test User\Photos été"
        run.side_effect = [result(windows + "\r\n"), result("/mnt/c/Users/Test User/Photos été\n")]
        with patch.object(Path, "is_dir", return_value=True):
            self.assertEqual(server.pick_folder("User prompt"), "/mnt/c/Users/Test User/Photos été")
        self.assertIn("-STA", run.call_args_list[0].args[0])
        self.assertNotIn("User prompt", run.call_args_list[0].args[0][-1])
        self.assertEqual(run.call_args_list[1].args[0], ["wslpath", "-u", windows])

    @patch.object(server.subprocess, "run", return_value=result())
    def test_cancel(self, run):
        self.assertIsNone(server.pick_folder("Choose"))
        run.assert_called_once()

    @patch.object(server.subprocess, "run", side_effect=FileNotFoundError())
    def test_no_interop(self, run):
        with self.assertRaisesRegex(ValueError, "/mnt/c"):
            server.pick_folder("Choose")

    @patch.object(server.subprocess, "run", return_value=result("/mnt/d/Photos\n"))
    def test_paste(self, run):
        self.assertEqual(server.local_path('"D:\\Photos"'), "/mnt/d/Photos")
        self.assertEqual(server.local_path("/home/me/Photos"), "/home/me/Photos")
        run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
