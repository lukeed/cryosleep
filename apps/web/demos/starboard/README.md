# starboard

The sample project in cryosleep's preflight demo: a pull request opened this machine, with its branch already built and its site running.

Try:

```sh
wget -qO- localhost:8080   # the site, as the server sends it
sh build.sh                # build it again
ls dist                    # what the build made
```

The first tab runs the server, and shows each request.
