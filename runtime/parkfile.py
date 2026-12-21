"""Bounded inspection of OpenRCT2 v33 saves for reporting conflicting map tiles."""
import gzip
import io
from struct import Struct, unpack_from

HEAD = Struct("<4sIIIQIQ")
ENTRY = Struct("<IQQ")
LIMIT = 96*1024*1024


def chunks(data):
    if len(data)<64:
        raise ValueError("Incomplete park save.")
    magic, version, minimum, count, size, compression, packed = HEAD.unpack_from(data)
    start = 64+count*ENTRY.size
    if (magic != b"PARK" or version!=33 or minimum>33 or not 1<=count<=64
            or size>LIMIT or start+packed!=len(data) or compression not in (0,1)):
        raise ValueError("Expected a complete OpenRCT2 version-33 park.")
    raw = data[start:]
    if compression:
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
            raw=stream.read(size+1)
    if len(raw)!=size:
        raise ValueError("Park size does not match its header.")
    result={}
    for i in range(count):
        kind, offset, length=ENTRY.unpack_from(data,64+i*ENTRY.size)
        if kind in result or offset+length>size:
            raise ValueError("Park chunk is invalid.")
        result[kind]=memoryview(raw)[offset:offset+length]
    if not {2,3,4,6,0x30,0x31,0x32}.issubset(result):
        raise ValueError("Park data is incomplete.")
    return result


def tile_changes(base, other):
    before, after = base[0x30], other[0x30]
    if before==after:
        return set()
    def each(buf):
        count=unpack_from("<I",buf,8)[0]
        if len(buf)!=12+16*count:
            raise ValueError("Unknown map layout.")
        start=12
        for offset in range(12,len(buf),16):
            if buf[offset+1]&128:
                yield buf[start:offset+16]
                start=offset+16
        if start!=len(buf):
            raise ValueError("Unterminated tile.")
    if before[:8]!=after[:8]:
        raise ValueError("The map was resized.")
    return {i for i,(a,b) in enumerate(zip(each(before),each(after),strict=True)) if a!=b}


def conflict(base, shared, local):
    try:
        orig, live, draft = (chunks(data) for data in (base,shared,local))
        overlap=tile_changes(orig,live) & tile_changes(orig,draft)
        if overlap:
            i=min(overlap)
            return f"Both copies changed {len(overlap)} map tile(s), including tile #{i}."
    except (ValueError, OSError):
        pass
    return "The shared park has changed since checkout. Its simulation and construction changes need a new base."

