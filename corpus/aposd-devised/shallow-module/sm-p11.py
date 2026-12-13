"""Archive type used for the weekly data exports."""

import zipfile


class ExportArchive(zipfile.ZipFile):
    """A zip archive holding one weekly export."""

    def __init__(self, file, mode="r", compression=zipfile.ZIP_STORED, allowZip64=True,
                 buffered=False):
        super().__init__(file, mode, compression, allowZip64)
        self.buffered = buffered

    def write(self, filename, arcname=None, compress_type=None):
        return super().write(filename, arcname, compress_type)

    def writestr(self, zinfo_or_arcname, data, compress_type=None):
        return super().writestr(zinfo_or_arcname, data, compress_type)

    def namelist(self):
        return super().namelist()

    def close(self):
        super().close()
