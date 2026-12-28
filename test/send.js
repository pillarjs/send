
process.env.NO_DEPRECATION = 'send'

var after = require('after')
var assert = require('assert')
var etag = require('etag')
var fs = require('fs')
var http = require('http')
var os = require('os')
var path = require('path')
var request = require('supertest')
var send = require('..')

// test server

var dateRegExp = /^\w{3}, \d+ \w+ \d+ \d+:\d+:\d+ \w+$/
var fixtures = path.join(__dirname, 'fixtures')
var app = http.createServer(function (req, res) {
  function error (err) {
    res.statusCode = err.status
    res.end(http.STATUS_CODES[err.status])
  }

  send(req, req.url, { root: fixtures })
    .on('error', error)
    .pipe(res)
})

describe('send(file).pipe(res)', function () {
  it('should stream the file contents', function (done) {
    request(app)
      .get('/name.txt')
      .expect('Content-Length', '4')
      .expect(200, 'tobi', done)
  })

  it('should stream a zero-length file', function (done) {
    request(app)
      .get('/empty.txt')
      .expect('Content-Length', '0')
      .expect(200, '', done)
  })

  it('should decode the given path as a URI', function (done) {
    request(app)
      .get('/some%20thing.txt')
      .expect(200, 'hey', done)
  })

  it('should serve files with dots in name', function (done) {
    request(app)
      .get('/do..ts.txt')
      .expect(200, '...', done)
  })

  it('should treat a malformed URI as a bad request', function (done) {
    request(app)
      .get('/some%99thing.txt')
      .expect(400, 'Bad Request', done)
  })

  it('should 400 on NULL bytes', function (done) {
    request(app)
      .get('/some%00thing.txt')
      .expect(400, 'Bad Request', done)
  })

  it('should treat an ENAMETOOLONG as a 404', function (done) {
    var path = Array(100).join('foobar')
    request(app)
      .get('/' + path)
      .expect(404, done)
  })

  it('should handle headers already sent error', function (done) {
    var app = http.createServer(function (req, res) {
      res.write('0')
      send(req, req.url, { root: fixtures })
        .on('error', function (err) { res.end(' - ' + err.message) })
        .pipe(res)
    })
    request(app)
      .get('/name.txt')
      .expect(200, '0 - Can\'t set headers after they are sent.', done)
  })

  it('should leave a response that ended before pipe alone', function (done) {
    var app = http.createServer(function (req, res) {
      res.end('done')
      send(req, req.url, { root: fixtures }).pipe(res)
    })
    expectEnded(app, '/name.txt', done)
  })

  it('should leave a response that ended after pipe alone', function (done) {
    var app = http.createServer(function (req, res) {
      send(req, req.url, { root: fixtures }).pipe(res)
      res.end('done')
    })
    expectEnded(app, '/name.txt', done)
  })

  it('should leave a response that ended alone when not found', function (done) {
    var app = http.createServer(function (req, res) {
      send(req, req.url, { root: fixtures }).pipe(res)
      res.end('done')
    })
    expectEnded(app, '/meow', done)
  })

  it('should emit an error when the response already ended', function (done) {
    var app = http.createServer(function (req, res) {
      res.end('done')
      send(req, req.url, { root: fixtures })
        .on('error', function (err) {
          assert.strictEqual(err.message, 'Can\'t set headers after they are sent.')
          cb()
        })
        .pipe(res)
    })
    var cb = after(2, done)
    request(app)
      .get('/name.txt')
      .expect(200, 'done', cb)
  })

  it('should support HEAD', function (done) {
    request(app)
      .head('/name.txt')
      .expect(200)
      .expect('Content-Length', '4')
      .expect(shouldNotHaveBody())
      .end(done)
  })

  it('should add an ETag header field', function (done) {
    request(app)
      .get('/name.txt')
      .expect('etag', /^W\/"[^"]+"$/)
      .end(done)
  })

  it('should add a Date header field', function (done) {
    request(app)
      .get('/name.txt')
      .expect('date', dateRegExp, done)
  })

  it('should add a Last-Modified header field', function (done) {
    request(app)
      .get('/name.txt')
      .expect('last-modified', dateRegExp, done)
  })

  it('should add a Accept-Ranges header field', function (done) {
    request(app)
      .get('/name.txt')
      .expect('Accept-Ranges', 'bytes', done)
  })

  it('should 404 if the file does not exist', function (done) {
    request(app)
      .get('/meow')
      .expect(404, 'Not Found', done)
  })

  it('should emit ENOENT if the file does not exist', function (done) {
    var app = http.createServer(function (req, res) {
      send(req, req.url, { root: fixtures })
        .on('error', function (err) { res.end(err.statusCode + ' ' + err.code) })
        .pipe(res)
    })

    request(app)
      .get('/meow')
      .expect(200, '404 ENOENT', done)
  })

  it('should not override content-type', function (done) {
    var app = http.createServer(function (req, res) {
      res.setHeader('Content-Type', 'application/x-custom')
      send(req, req.url, { root: fixtures }).pipe(res)
    })
    request(app)
      .get('/name.txt')
      .expect('Content-Type', 'application/x-custom', done)
  })

  it('should set Content-Type via mime map', function (done) {
    request(app)
      .get('/name.txt')
      .expect('Content-Type', 'text/plain; charset=utf-8')
      .expect(200, function (err) {
        if (err) return done(err)
        request(app)
          .get('/tobi.html')
          .expect('Content-Type', 'text/html; charset=utf-8')
          .expect(200, done)
      })
  })

  it('should default Content-Type to octet-stream', function (done) {
    request(app)
      .get('/no_ext')
      .expect('Content-Type', 'application/octet-stream')
      .expect(200, done)
  })

  it('should 404 if file disappears after stat, before open', function (done) {
    var app = http.createServer(function (req, res) {
      send(req, req.url, { root: 'test/fixtures' })
        .on('file', function () {
        // simulate file ENOENT after on open, after stat
          var fn = this.send
          this.send = function (path, stat) {
            fn.call(this, (path + '__xxx_no_exist'), stat)
          }
        })
        .pipe(res)
    })

    request(app)
      .get('/name.txt')
      .expect(404, done)
  })

  it('should 500 on file stream error', function (done) {
    var app = http.createServer(function (req, res) {
      send(req, req.url, { root: 'test/fixtures' })
        .on('stream', function (stream) {
        // simulate file error
          stream.on('open', function () {
            stream.emit('error', new Error('boom!'))
          })
        })
        .pipe(res)
    })

    request(app)
      .get('/name.txt')
      .expect(500, done)
  })

  describe('"headers" event', function () {
    it('should fire when sending file', function (done) {
      var cb = after(2, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', function () { cb() })
          .pipe(res)
      })

      request(server)
        .get('/name.txt')
        .expect(200, 'tobi', cb)
    })

    it('should not fire on 404', function (done) {
      var cb = after(1, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', function () { cb() })
          .pipe(res)
      })

      request(server)
        .get('/bogus')
        .expect(404, cb)
    })

    it('should fire on index', function (done) {
      var cb = after(2, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', function () { cb() })
          .pipe(res)
      })

      request(server)
        .get('/pets/')
        .expect(200, /tobi/, cb)
    })

    it('should not fire on redirect', function (done) {
      var cb = after(1, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', function () { cb() })
          .pipe(res)
      })

      request(server)
        .get('/pets')
        .expect(301, cb)
    })

    it('should provide path', function (done) {
      var cb = after(2, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', onHeaders)
          .pipe(res)
      })

      function onHeaders (res, filePath) {
        assert.ok(filePath)
        assert.strictEqual(path.normalize(filePath), path.normalize(path.join(fixtures, 'name.txt')))
        cb()
      }

      request(server)
        .get('/name.txt')
        .expect(200, 'tobi', cb)
    })

    it('should provide stat', function (done) {
      var cb = after(2, done)
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', onHeaders)
          .pipe(res)
      })

      function onHeaders (res, path, stat) {
        assert.ok(stat)
        assert.ok('ctime' in stat)
        assert.ok('mtime' in stat)
        cb()
      }

      request(server)
        .get('/name.txt')
        .expect(200, 'tobi', cb)
    })

    it('should allow altering headers', function (done) {
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('headers', onHeaders)
          .pipe(res)
      })

      function onHeaders (res, path, stat) {
        res.setHeader('Cache-Control', 'no-cache')
        res.setHeader('Content-Type', 'text/x-custom')
        res.setHeader('ETag', 'W/"everything"')
        res.setHeader('X-Created', stat.ctime.toUTCString())
      }

      request(server)
        .get('/name.txt')
        .expect(200)
        .expect('Cache-Control', 'no-cache')
        .expect('Content-Type', 'text/x-custom')
        .expect('ETag', 'W/"everything"')
        .expect('X-Created', dateRegExp)
        .expect('tobi')
        .end(done)
    })
  })

  describe('when "directory" listeners are present', function () {
    it('should be called when sending directory', function (done) {
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('directory', onDirectory)
          .pipe(res)
      })

      function onDirectory (res) {
        res.statusCode = 400
        res.end('No directory for you')
      }

      request(server)
        .get('/pets')
        .expect(400, 'No directory for you', done)
    })

    it('should be called with path', function (done) {
      var server = http.createServer(function (req, res) {
        send(req, req.url, { root: fixtures })
          .on('directory', onDirectory)
          .pipe(res)
      })

      function onDirectory (res, dirPath) {
        res.end(path.normalize(dirPath))
      }

      request(server)
        .get('/pets')
        .expect(200, path.normalize(path.join(fixtures, 'pets')), done)
    })
  })

  describe('when no "directory" listeners are present', function () {
    it('should redirect directories to trailing slash', function (done) {
      request(createServer({ root: fixtures }))
        .get('/pets')
        .expect('Location', '/pets/')
        .expect(301, done)
    })

    it('should respond with an HTML redirect', function (done) {
      request(createServer({ root: fixtures }))
        .get('/pets')
        .expect('Location', '/pets/')
        .expect('Content-Type', /html/)
        .expect(301, />Redirecting to \/pets\/</, done)
    })

    it('should respond with default Content-Security-Policy', function (done) {
      request(createServer({ root: fixtures }))
        .get('/pets')
        .expect('Location', '/pets/')
        .expect('Content-Security-Policy', "default-src 'none'")
        .expect(301, done)
    })

    it('should not redirect to protocol-relative locations', function (done) {
      request(createServer({ root: fixtures }))
        .get('//pets')
        .expect('Location', '/pets/')
        .expect(301, done)
    })

    it('should respond with an HTML redirect', function (done) {
      var app = http.createServer(function (req, res) {
        send(req, req.url.replace('/snow', '/snow ☃'), { root: 'test/fixtures' })
          .pipe(res)
      })

      request(app)
        .get('/snow')
        .expect('Location', '/snow%20%E2%98%83/')
        .expect('Content-Type', /html/)
        .expect(301, />Redirecting to \/snow%20%E2%98%83\/</, done)
    })
  })

  describe('when no "error" listeners are present', function () {
    it('should respond to errors directly', function (done) {
      request(createServer({ root: fixtures }))
        .get('/foobar')
        .expect(404, />Not Found</, done)
    })

    it('should respond with default Content-Security-Policy', function (done) {
      request(createServer({ root: fixtures }))
        .get('/foobar')
        .expect('Content-Security-Policy', "default-src 'none'")
        .expect(404, done)
    })

    it('should remove all previously-set headers', function (done) {
      var server = createServer({ root: fixtures }, function (req, res) {
        res.setHeader('X-Foo', 'bar')
      })

      request(server)
        .get('/foobar')
        .expect(shouldNotHaveHeader('X-Foo'))
        .expect(404, done)
    })
  })

  describe('with conditional-GET', function () {
    it('should remove Content headers with 304', function (done) {
      var server = createServer({ root: fixtures }, function (req, res) {
        res.setHeader('Content-Language', 'en-US')
        res.setHeader('Content-Location', 'http://localhost/name.txt')
        res.setHeader('Contents', 'foo')
      })

      request(server)
        .get('/name.txt')
        .expect(200, function (err, res) {
          if (err) return done(err)
          request(server)
            .get('/name.txt')
            .set('If-None-Match', res.headers.etag)
            .expect(shouldNotHaveHeader('Content-Language'))
            .expect(shouldNotHaveHeader('Content-Length'))
            .expect(shouldNotHaveHeader('Content-Type'))
            .expect('Content-Location', 'http://localhost/name.txt')
            .expect('Contents', 'foo')
            .expect(304, done)
        })
    })

    it('should not remove all Content-* headers', function (done) {
      var server = createServer({ root: fixtures }, function (req, res) {
        res.setHeader('Content-Location', 'http://localhost/name.txt')
        res.setHeader('Content-Security-Policy', 'default-src \'self\'')
      })

      request(server)
        .get('/name.txt')
        .expect(200, function (err, res) {
          if (err) return done(err)
          request(server)
            .get('/name.txt')
            .set('If-None-Match', res.headers.etag)
            .expect(shouldNotHaveHeader('Content-Length'))
            .expect(shouldNotHaveHeader('Content-Type'))
            .expect('Content-Location', 'http://localhost/name.txt')
            .expect('Content-Security-Policy', 'default-src \'self\'')
            .expect(304, done)
        })
    })

    describe('where "If-Match" is set', function () {
      it('should respond with 200 when "*"', function (done) {
        request(app)
          .get('/name.txt')
          .set('If-Match', '*')
          .expect(200, done)
      })

      it('should respond with 200 when "*" and etag disabled', function (done) {
        request(createServer({ etag: false, root: fixtures }))
          .get('/name.txt')
          .set('If-Match', '*')
          .expect(200, 'tobi', done)
      })

      it('should respond with 412 when ETag unmatched', function (done) {
        request(app)
          .get('/name.txt')
          .set('If-Match', ' "foo",, "bar" ,')
          .expect(412, done)
      })

      it('should respond with 200 when ETag matched', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            request(app)
              .get('/name.txt')
              .set('If-Match', '"foo", "bar", ' + res.headers.etag)
              .expect(200, done)
          })
      })
    })

    describe('where "If-Modified-Since" is set', function () {
      it('should respond with 304 when unmodified', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            request(app)
              .get('/name.txt')
              .set('If-Modified-Since', res.headers['last-modified'])
              .expect(304, done)
          })
      })

      it('should respond with 200 when modified', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var lmod = new Date(res.headers['last-modified'])
            var date = new Date(lmod - 60000)
            request(app)
              .get('/name.txt')
              .set('If-Modified-Since', date.toUTCString())
              .expect(200, 'tobi', done)
          })
      })
    })

    describe('where "If-None-Match" is set', function () {
      it('should respond with 304 when ETag matched', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            request(app)
              .get('/name.txt')
              .set('If-None-Match', res.headers.etag)
              .expect(304, done)
          })
      })

      it('should respond with 200 when ETag unmatched', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            request(app)
              .get('/name.txt')
              .set('If-None-Match', '"123"')
              .expect(200, 'tobi', done)
          })
      })
    })

    describe('where "If-Unmodified-Since" is set', function () {
      it('should respond with 200 when unmodified', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            request(app)
              .get('/name.txt')
              .set('If-Unmodified-Since', res.headers['last-modified'])
              .expect(200, done)
          })
      })

      it('should respond with 412 when modified', function (done) {
        request(app)
          .get('/name.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var lmod = new Date(res.headers['last-modified'])
            var date = new Date(lmod - 60000).toUTCString()
            request(app)
              .get('/name.txt')
              .set('If-Unmodified-Since', date)
              .expect(412, done)
          })
      })

      it('should respond with 200 when invalid date', function (done) {
        request(app)
          .get('/name.txt')
          .set('If-Unmodified-Since', 'foo')
          .expect(200, done)
      })
    })
  })

  describe('with Range request', function () {
    it('should support byte ranges', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=0-4')
        .expect(206, '12345', done)
    })

    it('should ignore non-byte ranges', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'items=0-4')
        .expect(200, '123456789', done)
    })

    it('should be inclusive', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=0-0')
        .expect(206, '1', done)
    })

    it('should set Content-Range', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=2-5')
        .expect('Content-Range', 'bytes 2-5/9')
        .expect(206, done)
    })

    it('should support -n', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=-3')
        .expect(206, '789', done)
    })

    it('should support n-', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=3-')
        .expect(206, '456789', done)
    })

    it('should respond with 206 "Partial Content"', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=0-4')
        .expect(206, done)
    })

    it('should set Content-Length to the # of octets transferred', function (done) {
      request(app)
        .get('/nums.txt')
        .set('Range', 'bytes=2-3')
        .expect('Content-Length', '2')
        .expect(206, '34', done)
    })

    describe('when last-byte-pos of the range is greater the length', function () {
      it('is taken to be equal to one less than the length', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'bytes=2-50')
          .expect('Content-Range', 'bytes 2-8/9')
          .expect(206, done)
      })

      it('should adapt the Content-Length accordingly', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'bytes=2-50')
          .expect('Content-Length', '7')
          .expect(206, done)
      })
    })

    describe('when the first- byte-pos of the range is greater length', function () {
      it('should respond with 416', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'bytes=9-50')
          .expect('Content-Range', 'bytes */9')
          .expect(416, done)
      })

      it('should emit error 416 with content-range header', function (done) {
        var server = http.createServer(function (req, res) {
          send(req, req.url, { root: fixtures })
            .on('error', function (err) {
              res.setHeader('X-Content-Range', err.headers['Content-Range'])
              res.statusCode = err.statusCode
              res.end(err.message)
            })
            .pipe(res)
        })

        request(server)
          .get('/nums.txt')
          .set('Range', 'bytes=9-50')
          .expect('X-Content-Range', 'bytes */9')
          .expect(416, done)
      })
    })

    describe('when syntactically invalid', function () {
      it('should respond with 200 and the entire contents', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'asdf')
          .expect(200, '123456789', done)
      })
    })

    describe('when multiple ranges', function () {
      it('should respond with 200 and the entire contents', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'bytes=1-1,3-')
          .expect(shouldNotHaveHeader('Content-Range'))
          .expect(200, '123456789', done)
      })

      it('should respond with 206 is all ranges can be combined', function (done) {
        request(app)
          .get('/nums.txt')
          .set('Range', 'bytes=1-2,3-5')
          .expect('Content-Range', 'bytes 1-5/9')
          .expect(206, '23456', done)
      })
    })

    describe('when if-range present', function () {
      it('should respond with parts when etag unchanged', function (done) {
        request(app)
          .get('/nums.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var etag = res.headers.etag

            request(app)
              .get('/nums.txt')
              .set('If-Range', etag)
              .set('Range', 'bytes=0-0')
              .expect(206, '1', done)
          })
      })

      it('should respond with 200 when etag changed', function (done) {
        request(app)
          .get('/nums.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var etag = res.headers.etag.replace(/"(.)/, '"0$1')

            request(app)
              .get('/nums.txt')
              .set('If-Range', etag)
              .set('Range', 'bytes=0-0')
              .expect(200, '123456789', done)
          })
      })

      it('should respond with parts when modified unchanged', function (done) {
        request(app)
          .get('/nums.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var modified = res.headers['last-modified']

            request(app)
              .get('/nums.txt')
              .set('If-Range', modified)
              .set('Range', 'bytes=0-0')
              .expect(206, '1', done)
          })
      })

      it('should respond with 200 when modified changed', function (done) {
        request(app)
          .get('/nums.txt')
          .expect(200, function (err, res) {
            if (err) return done(err)
            var modified = Date.parse(res.headers['last-modified']) - 20000

            request(app)
              .get('/nums.txt')
              .set('If-Range', new Date(modified).toUTCString())
              .set('Range', 'bytes=0-0')
              .expect(200, '123456789', done)
          })
      })

      it('should respond with 200 when invalid value', function (done) {
        request(app)
          .get('/nums.txt')
          .set('If-Range', 'foo')
          .set('Range', 'bytes=0-0')
          .expect(200, '123456789', done)
      })
    })
  })

  describe('when "options" is specified', function () {
    it('should support start/end', function (done) {
      request(createServer({ root: fixtures, start: 3, end: 5 }))
        .get('/nums.txt')
        .expect(200, '456', done)
    })

    it('should adjust too large end', function (done) {
      request(createServer({ root: fixtures, start: 3, end: 90 }))
        .get('/nums.txt')
        .expect(200, '456789', done)
    })

    it('should support start/end with Range request', function (done) {
      request(createServer({ root: fixtures, start: 0, end: 2 }))
        .get('/nums.txt')
        .set('Range', 'bytes=-2')
        .expect(206, '23', done)
    })

    it('should support start/end with unsatisfiable Range request', function (done) {
      request(createServer({ root: fixtures, start: 0, end: 2 }))
        .get('/nums.txt')
        .set('Range', 'bytes=5-9')
        .expect('Content-Range', 'bytes */3')
        .expect(416, done)
    })
  })
})

describe('send(file, options)', function () {
  describe('acceptRanges', function () {
    it('should support disabling accept-ranges', function (done) {
      request(createServer({ acceptRanges: false, root: fixtures }))
        .get('/nums.txt')
        .expect(shouldNotHaveHeader('Accept-Ranges'))
        .expect(200, done)
    })

    it('should ignore requested range', function (done) {
      request(createServer({ acceptRanges: false, root: fixtures }))
        .get('/nums.txt')
        .set('Range', 'bytes=0-2')
        .expect(shouldNotHaveHeader('Accept-Ranges'))
        .expect(shouldNotHaveHeader('Content-Range'))
        .expect(200, '123456789', done)
    })
  })

  describe('cacheControl', function () {
    it('should support disabling cache-control', function (done) {
      request(createServer({ cacheControl: false, root: fixtures }))
        .get('/name.txt')
        .expect(shouldNotHaveHeader('Cache-Control'))
        .expect(200, done)
    })

    it('should ignore maxAge option', function (done) {
      request(createServer({ cacheControl: false, maxAge: 1000, root: fixtures }))
        .get('/name.txt')
        .expect(shouldNotHaveHeader('Cache-Control'))
        .expect(200, done)
    })
  })

  describe('etag', function () {
    it('should support disabling etags', function (done) {
      request(createServer({ etag: false, root: fixtures }))
        .get('/name.txt')
        .expect(shouldNotHaveHeader('ETag'))
        .expect(200, done)
    })
  })

  describe('extensions', function () {
    it('should reject numbers', function (done) {
      request(createServer({ extensions: 42, root: fixtures }))
        .get('/pets/')
        .expect(500, /TypeError: extensions option/, done)
    })

    it('should reject true', function (done) {
      request(createServer({ extensions: true, root: fixtures }))
        .get('/pets/')
        .expect(500, /TypeError: extensions option/, done)
    })

    it('should be not be enabled by default', function (done) {
      request(createServer({ root: fixtures }))
        .get('/tobi')
        .expect(404, done)
    })

    it('should be configurable', function (done) {
      request(createServer({ extensions: 'txt', root: fixtures }))
        .get('/name')
        .expect(200, 'tobi', done)
    })

    it('should support disabling extensions', function (done) {
      request(createServer({ extensions: false, root: fixtures }))
        .get('/name')
        .expect(404, done)
    })

    it('should support fallbacks', function (done) {
      request(createServer({ extensions: ['htm', 'html', 'txt'], root: fixtures }))
        .get('/name')
        .expect(200, '<p>tobi</p>', done)
    })

    it('should 404 if nothing found', function (done) {
      request(createServer({ extensions: ['htm', 'html', 'txt'], root: fixtures }))
        .get('/bob')
        .expect(404, done)
    })

    it('should skip directories', function (done) {
      request(createServer({ extensions: ['file', 'dir'], root: fixtures }))
        .get('/name')
        .expect(404, done)
    })

    it('should not search if file has extension', function (done) {
      request(createServer({ extensions: 'html', root: fixtures }))
        .get('/thing.html')
        .expect(404, done)
    })
  })

  describe('lastModified', function () {
    it('should support disabling last-modified', function (done) {
      request(createServer({ lastModified: false, root: fixtures }))
        .get('/name.txt')
        .expect(shouldNotHaveHeader('Last-Modified'))
        .expect(200, done)
    })
  })

  describe('dotfiles', function () {
    it('should default to "ignore"', function (done) {
      request(createServer({ root: fixtures }))
        .get('/.hidden.txt')
        .expect(404, done)
    })

    it('should ignore file within dotfile directory', function (done) {
      request(createServer({ root: fixtures }))
        .get('/.mine/name.txt')
        .expect(404, done)
    })

    it('should reject bad value', function (done) {
      request(createServer({ dotfiles: 'bogus' }))
        .get('/name.txt')
        .expect(500, /dotfiles/, done)
    })

    describe('when "allow"', function (done) {
      it('should send dotfile', function (done) {
        request(createServer({ dotfiles: 'allow', root: fixtures }))
          .get('/.hidden.txt')
          .expect(200, 'secret', done)
      })

      it('should send within dotfile directory', function (done) {
        request(createServer({ dotfiles: 'allow', root: fixtures }))
          .get('/.mine/name.txt')
          .expect(200, /tobi/, done)
      })

      it('should 404 for non-existent dotfile', function (done) {
        request(createServer({ dotfiles: 'allow', root: fixtures }))
          .get('/.nothere')
          .expect(404, done)
      })
    })

    describe('when "deny"', function (done) {
      it('should 403 for dotfile', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.hidden.txt')
          .expect(403, done)
      })

      it('should 403 for dotfile directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.mine')
          .expect(403, done)
      })

      it('should 403 for dotfile directory with trailing slash', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.mine/')
          .expect(403, done)
      })

      it('should 403 for file within dotfile directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.mine/name.txt')
          .expect(403, done)
      })

      it('should 403 for non-existent dotfile', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.nothere')
          .expect(403, done)
      })

      it('should 403 for non-existent dotfile directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.what/name.txt')
          .expect(403, done)
      })

      it('should 403 for dotfile in directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/pets/.hidden')
          .expect(403, done)
      })

      it('should 403 for dotfile in dotfile directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: fixtures }))
          .get('/.mine/.hidden')
          .expect(403, done)
      })

      it('should send files in root dotfile directory', function (done) {
        request(createServer({ dotfiles: 'deny', root: path.join(fixtures, '.mine') }))
          .get('/name.txt')
          .expect(200, /tobi/, done)
      })

      it('should 403 for dotfile without root', function (done) {
        var server = http.createServer(function onRequest (req, res) {
          send(req, fixtures + '/.mine' + req.url, { dotfiles: 'deny' }).pipe(res)
        })

        request(server)
          .get('/name.txt')
          .expect(403, done)
      })
    })

    describe('when "ignore"', function (done) {
      it('should 404 for dotfile', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.hidden.txt')
          .expect(404, done)
      })

      it('should 404 for dotfile directory', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.mine')
          .expect(404, done)
      })

      it('should 404 for dotfile directory with trailing slash', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.mine/')
          .expect(404, done)
      })

      it('should 404 for file within dotfile directory', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.mine/name.txt')
          .expect(404, done)
      })

      it('should 404 for non-existent dotfile', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.nothere')
          .expect(404, done)
      })

      it('should 404 for non-existent dotfile directory', function (done) {
        request(createServer({ dotfiles: 'ignore', root: fixtures }))
          .get('/.what/name.txt')
          .expect(404, done)
      })

      it('should send files in root dotfile directory', function (done) {
        request(createServer({ dotfiles: 'ignore', root: path.join(fixtures, '.mine') }))
          .get('/name.txt')
          .expect(200, /tobi/, done)
      })

      it('should 404 for dotfile without root', function (done) {
        var server = http.createServer(function onRequest (req, res) {
          send(req, fixtures + '/.mine' + req.url, { dotfiles: 'ignore' }).pipe(res)
        })

        request(server)
          .get('/name.txt')
          .expect(404, done)
      })
    })
  })

  describe('immutable', function () {
    it('should default to false', function (done) {
      request(createServer({ root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=0', done)
    })

    it('should set immutable directive in Cache-Control', function (done) {
      request(createServer({ immutable: true, maxAge: '1h', root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=3600, immutable', done)
    })
  })

  describe('maxAge', function () {
    it('should default to 0', function (done) {
      request(createServer({ root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=0', done)
    })

    it('should floor to integer', function (done) {
      request(createServer({ maxAge: 123956, root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=123', done)
    })

    it('should accept string', function (done) {
      request(createServer({ maxAge: '30d', root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=2592000', done)
    })

    it('should max at 1 year', function (done) {
      request(createServer({ maxAge: '2y', root: fixtures }))
        .get('/name.txt')
        .expect('Cache-Control', 'public, max-age=31536000', done)
    })
  })

  describe('index', function () {
    it('should reject numbers', function (done) {
      request(createServer({ root: fixtures, index: 42 }))
        .get('/pets/')
        .expect(500, /TypeError: index option/, done)
    })

    it('should reject true', function (done) {
      request(createServer({ root: fixtures, index: true }))
        .get('/pets/')
        .expect(500, /TypeError: index option/, done)
    })

    it('should default to index.html', function (done) {
      request(createServer({ root: fixtures }))
        .get('/pets/')
        .expect(fs.readFileSync(path.join(fixtures, 'pets', 'index.html'), 'utf8'), done)
    })

    it('should be configurable', function (done) {
      request(createServer({ root: fixtures, index: 'tobi.html' }))
        .get('/')
        .expect(200, '<p>tobi</p>', done)
    })

    it('should support disabling', function (done) {
      request(createServer({ root: fixtures, index: false }))
        .get('/pets/')
        .expect(403, done)
    })

    it('should support fallbacks', function (done) {
      request(createServer({ root: fixtures, index: ['default.htm', 'index.html'] }))
        .get('/pets/')
        .expect(200, fs.readFileSync(path.join(fixtures, 'pets', 'index.html'), 'utf8'), done)
    })

    it('should 404 if no index file found (file)', function (done) {
      request(createServer({ root: fixtures, index: 'default.htm' }))
        .get('/pets/')
        .expect(404, done)
    })

    it('should 404 if no index file found (dir)', function (done) {
      request(createServer({ root: fixtures, index: 'pets' }))
        .get('/')
        .expect(404, done)
    })

    it('should not follow directories', function (done) {
      request(createServer({ root: fixtures, index: ['pets', 'name.txt'] }))
        .get('/')
        .expect(200, 'tobi', done)
    })

    it('should work without root', function (done) {
      var server = http.createServer(function (req, res) {
        var p = path.join(fixtures, 'pets').replace(/\\/g, '/') + '/'
        send(req, p, { index: ['index.html'] })
          .pipe(res)
      })

      request(server)
        .get('/')
        .expect(200, /tobi/, done)
    })

    it('should 404 if file path contains trailing slash (windows)', function (done) {
      request(createServer({ root: fixtures, index: false }))
        .get('/tobi.html/')
        .expect(404, done)
    })
  })

  describe('root', function () {
    describe('when given', function () {
      it('should join root', function (done) {
        request(createServer({ root: fixtures }))
          .get('/pets/../name.txt')
          .expect(200, 'tobi', done)
      })

      it('should work with trailing slash', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, req.url, { root: fixtures + '/' })
            .pipe(res)
        })

        request(app)
          .get('/name.txt')
          .expect(200, 'tobi', done)
      })

      it('should work with empty path', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, '', { root: fixtures })
            .pipe(res)
        })

        request(app)
          .get('/name.txt')
          .expect(301, /Redirecting to/, done)
      })

      //
      // NOTE: This is not a real part of the API, but
      //       over time this has become something users
      //       are doing, so this will prevent unseen
      //       regressions around this use-case.
      //
      it('should try as file with empty path', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, '', { root: path.join(fixtures, 'name.txt') })
            .pipe(res)
        })

        request(app)
          .get('/')
          .expect(200, 'tobi', done)
      })

      it('should restrict paths to within root', function (done) {
        request(createServer({ root: fixtures }))
          .get('/pets/../../send.js')
          .expect(403, done)
      })

      it('should allow .. in root', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, req.url, { root: fixtures + '/../fixtures' })
            .pipe(res)
        })

        request(app)
          .get('/pets/../../send.js')
          .expect(403, done)
      })

      it('should not allow root transversal', function (done) {
        request(createServer({ root: path.join(fixtures, 'name.d') }))
          .get('/../name.dir/name.txt')
          .expect(403, done)
      })

      it('should not allow root path disclosure', function (done) {
        request(createServer({ root: fixtures }))
          .get('/pets/../../fixtures/name.txt')
          .expect(403, done)
      })
    })

    describe('when missing', function () {
      it('should consider .. malicious', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, fixtures + req.url)
            .pipe(res)
        })

        request(app)
          .get('/../send.js')
          .expect(403, done)
      })

      it('should still serve files with dots in name', function (done) {
        var app = http.createServer(function (req, res) {
          send(req, fixtures + req.url)
            .pipe(res)
        })

        request(app)
          .get('/do..ts.txt')
          .expect(200, '...', done)
      })
    })
  })
})

describe('when the file changes between lookup and open', function () {
  // Simulates a file system (such as a build system mount) that regenerates
  // a file when it is opened, so its metadata differs from the lookup.
  var OLD_BODY = 'stale'
  var NEW_BODY = 'rebuilt contents'
  var OLD_MTIME = new Date('2000-01-01T00:00:00Z')
  var NEW_MTIME = new Date('2020-01-01T00:00:00Z')

  var afterOpen
  var dir
  var file
  var fsClose
  var fsOpen
  var openFds
  var opened
  var rebuild
  var uncaughtListeners

  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'send-'))
    file = path.join(dir, 'out.txt')
    writeFile(file, OLD_BODY, OLD_MTIME)

    rebuild = function () { writeFile(file, NEW_BODY, NEW_MTIME) }
    afterOpen = function () {}
    opened = 0
    openFds = new Set()
    uncaughtListeners = process.listeners('uncaughtException')
    fsOpen = fs.open
    fsClose = fs.close

    fs.open = function open (p) {
      var args = Array.prototype.slice.call(arguments)
      if (path.resolve(p) === file) {
        rebuild()
        var callback = args.pop()
        args.push(function (err, fd) {
          if (!err) {
            opened++
            openFds.add(fd)
          }
          callback.apply(this, arguments)
          afterOpen(err)
        })
      }
      return fsOpen.apply(this, args)
    }

    fs.close = function close (fd, callback) {
      return fsClose.call(this, fd, function (err) {
        if (!err) openFds.delete(fd)
        callback.apply(this, arguments)
      })
    }
  })

  afterEach(function () {
    fs.open = fsOpen
    fs.close = fsClose
    process.removeAllListeners('uncaughtException')
    uncaughtListeners.forEach(function (listener) {
      process.on('uncaughtException', listener)
    })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function lookupStat () {
    var stat = fs.statSync(file)
    assert.strictEqual(stat.size, OLD_BODY.length)
    return stat
  }

  function server (opts, fn) {
    return http.createServer(function (req, res) {
      var stream = send(req, req.url, Object.assign({ root: dir }, opts))
      fn && fn(stream)
      stream.pipe(res)
    })
  }

  function expectFdsClosed (done) {
    return function (err) {
      if (err) return done(err)
      var tries = 0
      check()

      function check () {
        if (openFds.size === 0) return done()
        if (++tries > 100) return done(new Error('leaked fds ' + Array.from(openFds)))
        setTimeout(check, 10)
      }
    }
  }

  // request a file where serving it throws `pattern`, staying connected until
  // the file is closed as disconnecting would also close it
  function expectThrow (pattern, opts, fn, done) {
    var req
    var app = server(opts, fn)

    // take over from the runner, which is restored by afterEach
    process.removeAllListeners('uncaughtException')
    process.once('uncaughtException', function (err) {
      if (!pattern.test(err)) return finish(err)
      expectFdsClosed(finish)()
    })

    app.listen(0, function () {
      req = http.get({ port: app.address().port, path: '/out.txt' })
      req.on('error', function () {})
    })

    function finish (err) {
      req.destroy()
      app.close()
      if (err) return done(err)
      assert.strictEqual(opened, 1)
      done()
    }
  }

  it('should use the metadata of the opened file', function (done) {
    var newStat
    rebuild = function () {
      writeFile(file, NEW_BODY, NEW_MTIME)
      newStat = fs.statSync(file)
    }
    lookupStat()

    request(server())
      .get('/out.txt')
      .expect('Content-Length', String(NEW_BODY.length))
      .expect('Last-Modified', NEW_MTIME.toUTCString())
      .expect(function (res) {
        assert.strictEqual(res.headers.etag, etag(newStat))
      })
      .expect(200, NEW_BODY, expectFdsClosed(done))
  })

  it('should serve a file that shrank', function (done) {
    writeFile(file, NEW_BODY, OLD_MTIME)
    rebuild = function () { writeFile(file, OLD_BODY, NEW_MTIME) }

    request(server())
      .get('/out.txt')
      .expect('Content-Length', String(OLD_BODY.length))
      .expect(200, OLD_BODY, expectFdsClosed(done))
  })

  it('should keep reading the opened file if the path is replaced', function (done) {
    rebuild = function () {}

    request(server({}, function (stream) {
      stream.on('headers', function () {
        // moved aside as Windows cannot rename over an open file
        fs.renameSync(file, path.join(dir, 'moved.txt'))
        writeFile(file, NEW_BODY, NEW_MTIME)
      })
    }))
      .get('/out.txt')
      .expect('Content-Length', String(OLD_BODY.length))
      .expect(200, OLD_BODY, function (err) {
        if (err) return done(err)
        assert.strictEqual(fs.readFileSync(file, 'utf8'), NEW_BODY)
        expectFdsClosed(done)()
      })
  })

  it('should give "headers" listeners the stat of the opened file', function (done) {
    var headerStat
    var lookup

    request(server({}, function (stream) {
      stream.on('file', function (path, stat) { lookup = stat })
      stream.on('headers', function (res, path, stat) { headerStat = stat })
    }))
      .get('/out.txt')
      .expect(200, NEW_BODY, function (err) {
        if (err) return done(err)
        assert.strictEqual(lookup.size, OLD_BODY.length)
        assert.strictEqual(headerStat.size, NEW_BODY.length)
        assert.strictEqual(headerStat.mtime.getTime(), NEW_MTIME.getTime())
        expectFdsClosed(done)()
      })
  })

  it('should use the opened file for HEAD', function (done) {
    request(server())
      .head('/out.txt')
      .expect('Content-Length', String(NEW_BODY.length))
      .expect('Last-Modified', NEW_MTIME.toUTCString())
      .expect(200, expectFdsClosed(done))
  })

  it('should satisfy a range that is only within the opened file', function (done) {
    request(server())
      .get('/out.txt')
      .set('Range', 'bytes=8-10')
      .expect('Content-Range', 'bytes 8-10/' + NEW_BODY.length)
      .expect('Content-Length', '3')
      .expect(206, NEW_BODY.slice(8, 11), expectFdsClosed(done))
  })

  it('should resolve suffix ranges against the opened file', function (done) {
    var start = NEW_BODY.length - 4
    request(server())
      .get('/out.txt')
      .set('Range', 'bytes=-4')
      .expect('Content-Range', 'bytes ' + start + '-' + (NEW_BODY.length - 1) + '/' + NEW_BODY.length)
      .expect(206, NEW_BODY.slice(start), expectFdsClosed(done))
  })

  it('should report the opened file size when unsatisfiable', function (done) {
    request(server())
      .get('/out.txt')
      .set('Range', 'bytes=100-')
      .expect('Content-Range', 'bytes */' + NEW_BODY.length)
      .expect(416, expectFdsClosed(done))
  })

  it('should not honor an If-Range of the looked up file', function (done) {
    request(server())
      .get('/out.txt')
      .set('Range', 'bytes=0-1')
      .set('If-Range', etag(lookupStat()))
      .expect(shouldNotHaveHeader('Content-Range'))
      .expect(200, NEW_BODY, expectFdsClosed(done))
  })

  it('should not 304 on the ETag of the looked up file', function (done) {
    request(server())
      .get('/out.txt')
      .set('If-None-Match', etag(lookupStat()))
      .expect(200, NEW_BODY, expectFdsClosed(done))
  })

  it('should not 304 on the date of the looked up file', function (done) {
    request(server())
      .get('/out.txt')
      .set('If-Modified-Since', OLD_MTIME.toUTCString())
      .expect(200, NEW_BODY, expectFdsClosed(done))
  })

  it('should 304 on the ETag of the opened file', function (done) {
    var app = server()
    request(app)
      .get('/out.txt')
      .expect(200, function (err, res) {
        if (err) return done(err)
        request(app)
          .get('/out.txt')
          .set('If-None-Match', res.headers.etag)
          .expect(304, expectFdsClosed(done))
      })
  })

  it('should 412 on the ETag of the looked up file', function (done) {
    request(server())
      .get('/out.txt')
      .set('If-Match', etag(lookupStat()))
      .expect(412, expectFdsClosed(done))
  })

  it('should 404 when removed before open', function (done) {
    rebuild = function () { fs.unlinkSync(file) }

    request(server())
      .get('/out.txt')
      .expect(404, expectFdsClosed(done))
  })

  it('should 500 when replaced by a directory before open', function (done) {
    rebuild = function () {
      fs.unlinkSync(file)
      fs.mkdirSync(file)
    }

    request(server())
      .get('/out.txt')
      .expect(500, expectFdsClosed(done))
  })

  it('should emit "open" and "ready" on the file stream', function (done) {
    var events = []

    request(server({}, function (stream) {
      stream.on('stream', function (stream) {
        stream.on('open', function () { events.push('open') })
        stream.on('ready', function () { events.push('ready') })
      })
    }))
      .get('/out.txt')
      .expect(200, NEW_BODY, function (err) {
        if (err) return done(err)
        assert.deepStrictEqual(events, ['open', 'ready'])
        expectFdsClosed(done)()
      })
  })

  it('should set the path of the file stream', function (done) {
    var streamPath

    request(server({}, function (stream) {
      stream.on('stream', function (fileStream) { streamPath = fileStream.path })
    }))
      .get('/out.txt')
      .expect(200, NEW_BODY, function (err) {
        if (err) return done(err)
        assert.strictEqual(streamPath, file)
        expectFdsClosed(done)()
      })
  })

  it('should close the file when the client aborts', function (done) {
    var req
    var app = server({}, function (stream) {
      stream.on('stream', function (fileStream) {
        fileStream.once('data', function () { req.destroy() })
        fileStream.on('close', function () {
          app.close()
          expectFdsClosed(done)()
        })
      })
    })

    rebuild = function () { fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024, 'x')) }

    app.listen(0, function () {
      req = http.get({ port: app.address().port, path: '/out.txt' }, function (res) {
        res.resume()
      })
      req.on('error', function () {})
    })
  })

  it('should close the file when a "headers" listener throws', function (done) {
    expectThrow(/boom/, {}, function (stream) {
      stream.on('headers', function () { throw new Error('boom') })
    }, done)
  })

  it('should close the file when a "stream" listener throws', function (done) {
    expectThrow(/boom/, {}, function (stream) {
      stream.on('stream', function () { throw new Error('boom') })
    }, done)
  })

  it('should close the file when the read options are invalid', function (done) {
    expectThrow(/"start"/, { start: '1' }, null, done)
  })

  it('should not open the file again when ReadStream is patched', function (done) {
    // as graceful-fs does to every ReadStream
    var proto = fs.ReadStream.prototype
    var protoOpen = Object.getOwnPropertyDescriptor(proto, 'open')
    proto.open = function () {
      var self = this
      fs.open(this.path, this.flags, this.mode, function (err, fd) {
        if (err) return self.emit('error', err)
        self.fd = fd
        self.emit('open', fd)
      })
    }

    request(server())
      .get('/out.txt')
      .expect(200, NEW_BODY, function (err) {
        Object.defineProperty(proto, 'open', protoOpen)
        if (err) return done(err)
        assert.strictEqual(opened, 1)
        expectFdsClosed(done)()
      })
  })

  it('should leave a response sent while opening alone', function (done) {
    var cb = after(2, expectFdsClosed(done))
    var res
    var app = http.createServer(function (req, _res) {
      res = _res
      send(req, req.url, { root: dir }).pipe(res)
    })
    rebuild = function () {
      res.statusCode = 503
      res.end('timeout')
    }
    afterOpen = cb

    request(app)
      .get('/out.txt')
      .expect(503, 'timeout', cb)
  })

  it('should leave a response sent while failing to open alone', function (done) {
    var cb = after(2, done)
    var res
    var app = http.createServer(function (req, _res) {
      res = _res
      send(req, req.url, { root: dir }).pipe(res)
    })
    rebuild = function () {
      fs.unlinkSync(file)
      res.statusCode = 503
      res.end('timeout')
    }
    afterOpen = function (err) {
      assert.strictEqual(err.code, 'ENOENT')
      cb()
    }

    request(app)
      .get('/out.txt')
      .expect(503, 'timeout', cb)
  })

  it('should not send to a client that disconnected while opening', function (done) {
    var events = []
    var fsFstat = fs.fstat
    var req
    var res
    var app = http.createServer(function (req, _res) {
      res = _res
      send(req, req.url, { root: dir })
        .on('headers', function () { events.push('headers') })
        .on('stream', function () { events.push('stream') })
        .pipe(res)
    })

    // hold back the result until the disconnect has been noticed
    fs.fstat = function fstat (fd, callback) {
      fs.fstat = fsFstat
      return fsFstat.call(this, fd, function (err, stat) {
        res.on('close', function () {
          callback(err, stat)
          app.close()
          assert.deepStrictEqual(events, [])
          expectFdsClosed(done)()
        })
        req.destroy()
      })
    }

    app.listen(0, function () {
      req = http.get({ port: app.address().port, path: '/out.txt' })
      req.on('error', function () {})
    })
  })

  it('should ignore an options.fd and leave it to its owner', function (done) {
    var other = path.join(dir, 'other.txt')
    fs.writeFileSync(other, 'not this file')
    var ownFd = fs.openSync(other, 'r')

    request(server({ fd: ownFd }))
      .get('/out.txt')
      .expect('Content-Length', String(NEW_BODY.length))
      .expect(200, NEW_BODY, function (err) {
        if (err) return done(err)
        // the caller still owns its descriptor
        assert.doesNotThrow(function () { fs.fstatSync(ownFd) })
        fs.closeSync(ownFd)
        expectFdsClosed(done)()
      })
  })
})

// expect the response to be left alone once the lookup of the path is done
function expectEnded (app, url, done) {
  var fsStat = fs.stat
  var cb = after(2, function (err) {
    fs.stat = fsStat
    done(err)
  })

  fs.stat = function stat (path, callback) {
    return fsStat.call(this, path, function () {
      callback.apply(this, arguments)
      cb()
    })
  }

  request(app)
    .get(url)
    .expect(200, 'done', cb)
}

function writeFile (file, body, mtime) {
  fs.writeFileSync(file, body)
  fs.utimesSync(file, mtime, mtime)
}

function createServer (opts, fn) {
  return http.createServer(function onRequest (req, res) {
    try {
      fn && fn(req, res)
      send(req, req.url, opts).pipe(res)
    } catch (err) {
      res.statusCode = 500
      res.end(String(err))
    }
  })
}

function shouldNotHaveBody () {
  return function (res) {
    assert.ok(res.text === '' || res.text === undefined)
  }
}

function shouldNotHaveHeader (header) {
  return function (res) {
    assert.ok(!(header.toLowerCase() in res.headers), 'should not have header ' + header)
  }
}
