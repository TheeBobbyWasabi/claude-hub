#!/bin/bash
# Run after changing anything in web/: stamps a new build number so open pages reload themselves.
cd "$(dirname "$0")/${1:-web}" || exit 1
n=$(sed 's/<meta name="build"[^>]*>//' index.html | cat - app.js view3d.js term.js theme.js | md5sum | cut -c1-12)
sed -i "s/<meta name=\"build\" content=\"[^\"]*\">/<meta name=\"build\" content=\"$n\">/" index.html && echo "build $n"
