from typing import Annotated

from pydantic import StringConstraints


ProjectKey = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]
