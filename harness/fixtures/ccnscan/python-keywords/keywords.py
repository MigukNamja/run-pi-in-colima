def classify(value, fallback=None):
    if value and fallback or not value:
        return fallback if value else None
    for item in value:
        while item:
            item -= 1
    try:
        return value
    except TypeError:
        return None
